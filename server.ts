import crypto from "node:crypto";
import {
	type Ctx,
	defineFacet,
	type JsonValue,
	type PiRoamPrincipal,
	type Schema,
	unknown,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { getConnector, listConnectorDescriptors } from "./connectors.ts";
import {
	type CalendarActionResult,
	type CalendarData,
	type CalendarEvent,
	CalendarHubKind,
	type CalendarSettings,
	type CalendarSource,
	type CalendarSourceKind,
} from "./contract.ts";
import { exportEventsToIcs, parseIcs } from "./ics.ts";
import {
	CALENDAR_COLORS,
	DEFAULT_REFRESH_MINUTES,
	DEFAULT_SOURCE_ID,
	defaultCalendarData,
	normalizeCalendarData,
	normalizeEvent,
	normalizeRecurrence,
	normalizeSettings,
	sanitizeColor,
	sanitizeFeedUrl,
} from "./model.ts";
import { calendarPlugin } from "./plugin.ts";

const connectors = listConnectorDescriptors();

const CalendarStore = calendarPlugin.thingValue(CalendarHubKind, "calendar", {
	version: 1,
	schema: unknown() as unknown as Schema<JsonValue>,
	empty: defaultCalendarData(connectors) as unknown as JsonValue,
});

interface AddEventInput {
	title?: string;
	start?: string;
	end?: string;
	allDay?: boolean;
	description?: string;
	location?: string;
	sourceId?: string;
	color?: string;
	recurrence?: unknown;
	status?: string;
}

interface UpdateEventInput extends AddEventInput {
	id?: string;
	clearDescription?: boolean;
	clearLocation?: boolean;
	clearColor?: boolean;
	clearRecurrence?: boolean;
}

interface AddSourceInput {
	name?: string;
	kind?: CalendarSourceKind;
	color?: string;
	url?: string;
	refreshMinutes?: number;
}

interface UpdateSourceInput {
	id?: string;
	name?: string;
	color?: string;
	enabled?: boolean;
	url?: string;
	refreshMinutes?: number;
}

export default defineFacet((host) => {
	thingServer(host, CalendarHubKind, {
		values: [CalendarStore],
		implement: ({ thing, self }) => {
			const store = CalendarStore.at(self, thing);
			const dataWatch = self.derive(
				[store.value],
				([raw]) => normalizeCalendarData(raw as Partial<CalendarData>, connectors) as unknown as JsonValue,
			);

			const readNormalized = (): CalendarData =>
				normalizeCalendarData(store.value.value as Partial<CalendarData>, connectors);

			const mutate = async (ctx: Ctx<PiRoamPrincipal>, fn: (data: CalendarData) => CalendarData) => {
				await store.update((cur) => {
					const normalized = normalizeCalendarData(cur as Partial<CalendarData>, connectors);
					return JSON.parse(JSON.stringify(fn(normalized))) as JsonValue;
				}, ctx);
			};

			let syncing = false;

			const syncExternalSources = async (
				ctx: Ctx<PiRoamPrincipal>,
				sourceId?: string,
				signal?: AbortSignal,
			): Promise<CalendarActionResult<{ synced: number; failed: number }>> => {
				if (syncing) {
					return { ok: true, message: "Sync already in progress.", data: { synced: 0, failed: 0 } };
				}
				syncing = true;
				try {
					const snapshot = readNormalized();
					const targets = snapshot.sources.filter(
						(s) => s.kind !== "local" && s.enabled && (sourceId === undefined || s.id === sourceId),
					);
					if (targets.length === 0) {
						return { ok: true, message: "No enabled external calendar sources to sync.", data: { synced: 0, failed: 0 } };
					}

					let synced = 0;
					let failed = 0;
					const nowIso = new Date().toISOString();

					for (const src of targets) {
						const connector = getConnector(src.kind);
						if (!connector || !connector.descriptor.available) {
							failed++;
							await mutate(ctx, (data) => ({
								...data,
								sources: data.sources.map((s) =>
									s.id === src.id ? { ...s, lastError: `Connector "${src.kind}" is not available yet.` } : s,
								),
							}));
							continue;
						}

						const res = await connector.sync(src, signal);
						if (!res.ok) {
							failed++;
							await mutate(ctx, (data) => ({
								...data,
								sources: data.sources.map((s) =>
									s.id === src.id ? { ...s, lastError: res.error ?? "Sync failed." } : s,
								),
							}));
							continue;
						}

						synced++;
						await mutate(ctx, (data) => {
							const otherEvents = data.events.filter((ev) => ev.sourceId !== src.id);
							return {
								...data,
								sources: data.sources.map((s) =>
									s.id === src.id ? { ...s, lastSyncedAt: nowIso, lastError: undefined } : s,
								),
								events: [...otherEvents, ...res.events],
							};
						});
					}

					return {
						ok: failed === 0,
						message:
							failed === 0
								? `Synced ${synced} calendar source(s).`
								: `Synced ${synced} source(s), ${failed} failed.`,
						data: { synced, failed },
					};
				} finally {
					syncing = false;
				}
			};

			// Background periodic sync for enabled external .ics feeds.
			self.onLive(async (liveCtx) => {
				const controller = new AbortController();
				const timer = setInterval(() => {
					const data = readNormalized();
					const nowMs = Date.now();
					for (const src of data.sources) {
						if (src.kind === "local" || !src.enabled) continue;
						const intervalMs = (src.refreshMinutes ?? DEFAULT_REFRESH_MINUTES) * 60_000;
						const lastMs = src.lastSyncedAt ? Date.parse(src.lastSyncedAt) : 0;
						if (!Number.isFinite(lastMs) || nowMs - lastMs >= intervalMs) {
							void syncExternalSources(liveCtx, src.id, controller.signal).catch(() => {
								// ignore transient background sync error
							});
						}
					}
				}, 60_000);

				await untilAborted(liveCtx).finally(() => {
					clearInterval(timer);
					controller.abort();
				});
			});

			return {
				data: () => dataWatch,

				async addEvent(raw: unknown, ctx): Promise<CalendarActionResult<{ event: CalendarEvent }>> {
					if (!raw || typeof raw !== "object") {
						return { ok: false, message: "Invalid event payload." };
					}
					const input = raw as AddEventInput;
					const data = readNormalized();
					const requestedSourceId = input.sourceId?.trim() || DEFAULT_SOURCE_ID;
					const source =
						data.sources.find((s) => s.id === requestedSourceId) ??
						data.sources.find((s) => s.kind === "local");
					if (!source) {
						return { ok: false, message: "No local calendar source available." };
					}
					if (source.readOnly) {
						return { ok: false, message: `Calendar "${source.name}" is read-only.` };
					}

					const nowIso = new Date().toISOString();
					const candidate = normalizeEvent({
						id: crypto.randomUUID(),
						sourceId: source.id,
						title: input.title,
						description: input.description,
						location: input.location,
						allDay: Boolean(input.allDay),
						start: input.start,
						end: input.end,
						color: input.color,
						recurrence: input.recurrence ? normalizeRecurrence(input.recurrence) : undefined,
						status: (input.status as CalendarEvent["status"]) ?? "confirmed",
						createdAt: nowIso,
						updatedAt: nowIso,
					});

					if (!candidate) {
						return { ok: false, message: "Event requires a valid title and start date/time." };
					}

					await mutate(ctx, (cur) => ({
						...cur,
						events: [...cur.events, candidate],
					}));

					return { ok: true, message: `Added "${candidate.title}".`, data: { event: candidate } };
				},

				async updateEvent(raw: unknown, ctx): Promise<CalendarActionResult<{ event: CalendarEvent }>> {
					if (!raw || typeof raw !== "object") {
						return { ok: false, message: "Invalid update payload." };
					}
					const input = raw as UpdateEventInput;
					const id = input.id?.trim();
					if (!id) return { ok: false, message: "Event id is required." };

					const data = readNormalized();
					const existing = data.events.find((e) => e.id === id);
					if (!existing) return { ok: false, message: "Event not found." };

					const currentSource = data.sources.find((s) => s.id === existing.sourceId);
					if (currentSource?.readOnly) {
						return { ok: false, message: `Events in "${currentSource.name}" are read-only.` };
					}

					let nextSourceId = existing.sourceId;
					if (input.sourceId && input.sourceId.trim() !== existing.sourceId) {
						const target = data.sources.find((s) => s.id === input.sourceId?.trim());
						if (!target) return { ok: false, message: "Target calendar source not found." };
						if (target.readOnly) return { ok: false, message: `Calendar "${target.name}" is read-only.` };
						nextSourceId = target.id;
					}

					const merged = normalizeEvent({
						...existing,
						sourceId: nextSourceId,
						title: input.title !== undefined ? input.title : existing.title,
						description: input.clearDescription
							? undefined
							: input.description !== undefined
								? input.description
								: existing.description,
						location: input.clearLocation
							? undefined
							: input.location !== undefined
								? input.location
								: existing.location,
						allDay: input.allDay !== undefined ? Boolean(input.allDay) : existing.allDay,
						start: input.start !== undefined ? input.start : existing.start,
						end: input.end !== undefined ? input.end : existing.end,
						color: input.clearColor ? undefined : input.color !== undefined ? input.color : existing.color,
						recurrence: input.clearRecurrence
							? undefined
							: input.recurrence !== undefined
								? normalizeRecurrence(input.recurrence)
								: existing.recurrence,
						status: input.status !== undefined ? (input.status as CalendarEvent["status"]) : existing.status,
						updatedAt: new Date().toISOString(),
					});

					if (!merged) {
						return { ok: false, message: "Updated event has invalid title or date/time." };
					}

					await mutate(ctx, (cur) => ({
						...cur,
						events: cur.events.map((ev) => (ev.id === id ? merged : ev)),
					}));

					return { ok: true, message: `Updated "${merged.title}".`, data: { event: merged } };
				},

				async removeEvent({ id }, ctx): Promise<CalendarActionResult<{ removed: boolean }>> {
					const data = readNormalized();
					const existing = data.events.find((e) => e.id === id);
					if (!existing) {
						return { ok: false, message: "Event not found.", data: { removed: false } };
					}
					const source = data.sources.find((s) => s.id === existing.sourceId);
					if (source?.readOnly) {
						return { ok: false, message: `Events in "${source.name}" are read-only.`, data: { removed: false } };
					}

					await mutate(ctx, (cur) => ({
						...cur,
						events: cur.events.filter((ev) => ev.id !== id),
					}));
					return { ok: true, message: `Removed "${existing.title}".`, data: { removed: true } };
				},

				async addSource(raw: unknown, ctx): Promise<CalendarActionResult<{ source: CalendarSource }>> {
					if (!raw || typeof raw !== "object") {
						return { ok: false, message: "Invalid source payload." };
					}
					const input = raw as AddSourceInput;
					const name = String(input.name ?? "").trim();
					if (!name) return { ok: false, message: "Calendar name is required." };

					const kind: CalendarSourceKind = input.kind ?? "local";
					if (kind !== "local" && kind !== "ics_url") {
						return { ok: false, message: `Connector "${kind}" is planned and not yet available.` };
					}

					let url: string | undefined;
					if (kind === "ics_url") {
						url = sanitizeFeedUrl(input.url);
						if (!url) return { ok: false, message: "A valid http(s):// or webcal:// .ics URL is required." };
					}

					const data = readNormalized();
					const id = `cal-${crypto.randomUUID().slice(0, 8)}`;
					const color = sanitizeColor(
						input.color,
						CALENDAR_COLORS[data.sources.length % CALENDAR_COLORS.length],
					);
					const source: CalendarSource = {
						id,
						name: name.slice(0, 80),
						kind,
						color,
						enabled: true,
						readOnly: kind !== "local",
						url,
						refreshMinutes:
							kind === "ics_url"
								? Math.max(5, Math.min(1440, Math.round(Number(input.refreshMinutes ?? DEFAULT_REFRESH_MINUTES))))
								: undefined,
					};

					await mutate(ctx, (cur) => ({
						...cur,
						sources: [...cur.sources, source],
					}));

					if (kind === "ics_url") {
						const syncRes = await syncExternalSources(ctx, source.id);
						return {
							ok: true,
							message: syncRes.ok
								? `Subscribed to "${source.name}" and synced.`
								: `Subscribed to "${source.name}" (initial sync failed: ${syncRes.message}).`,
							data: { source },
						};
					}

					return { ok: true, message: `Created calendar "${source.name}".`, data: { source } };
				},

				async updateSource(raw: unknown, ctx): Promise<CalendarActionResult<{ source: CalendarSource }>> {
					if (!raw || typeof raw !== "object") {
						return { ok: false, message: "Invalid source update payload." };
					}
					const input = raw as UpdateSourceInput;
					const id = input.id?.trim();
					if (!id) return { ok: false, message: "Source id is required." };

					const data = readNormalized();
					const existing = data.sources.find((s) => s.id === id);
					if (!existing) return { ok: false, message: "Calendar source not found." };

					let nextUrl = existing.url;
					if (existing.kind === "ics_url" && input.url !== undefined) {
						const sanitized = sanitizeFeedUrl(input.url);
						if (!sanitized) return { ok: false, message: "Invalid .ics feed URL." };
						nextUrl = sanitized;
					}

					const updated: CalendarSource = {
						...existing,
						name: input.name !== undefined && input.name.trim() ? input.name.trim().slice(0, 80) : existing.name,
						color: input.color !== undefined ? sanitizeColor(input.color, existing.color) : existing.color,
						enabled: input.enabled !== undefined ? Boolean(input.enabled) : existing.enabled,
						url: nextUrl,
						refreshMinutes:
							existing.kind === "ics_url" && input.refreshMinutes !== undefined
								? Math.max(5, Math.min(1440, Math.round(Number(input.refreshMinutes))))
								: existing.refreshMinutes,
					};

					await mutate(ctx, (cur) => ({
						...cur,
						sources: cur.sources.map((s) => (s.id === id ? updated : s)),
					}));

					return { ok: true, message: `Updated "${updated.name}".`, data: { source: updated } };
				},

				async removeSource({ id }, ctx): Promise<CalendarActionResult<{ removed: boolean }>> {
					const data = readNormalized();
					const target = data.sources.find((s) => s.id === id);
					if (!target) {
						return { ok: false, message: "Calendar source not found.", data: { removed: false } };
					}
					if (target.kind === "local") {
						const localCount = data.sources.filter((s) => s.kind === "local").length;
						if (localCount <= 1) {
							return {
								ok: false,
								message: "Cannot remove the last local calendar.",
								data: { removed: false },
							};
						}
					}

					await mutate(ctx, (cur) => ({
						...cur,
						sources: cur.sources.filter((s) => s.id !== id),
						events: cur.events.filter((ev) => ev.sourceId !== id),
					}));

					return { ok: true, message: `Removed calendar "${target.name}".`, data: { removed: true } };
				},

				async syncSources(raw: unknown, ctx): Promise<CalendarActionResult<{ synced: number; failed: number }>> {
					const sourceId =
						raw && typeof raw === "object" && typeof (raw as { sourceId?: unknown }).sourceId === "string"
							? (raw as { sourceId: string }).sourceId.trim() || undefined
							: undefined;
					return syncExternalSources(ctx, sourceId);
				},

				async importIcs(
					raw: unknown,
					ctx,
				): Promise<CalendarActionResult<{ imported: number; updated: number; skipped: number }>> {
					if (!raw || typeof raw !== "object") {
						return { ok: false, message: "Invalid import payload." };
					}
					const { icsText, sourceId } = raw as { icsText?: string; sourceId?: string };
					if (typeof icsText !== "string" || !icsText.trim()) {
						return { ok: false, message: "Empty .ics content." };
					}

					const data = readNormalized();
					const targetSource =
						data.sources.find((s) => s.id === sourceId && !s.readOnly) ??
						data.sources.find((s) => s.kind === "local");
					if (!targetSource) {
						return { ok: false, message: "No writable local calendar found." };
					}

					const parsed = parseIcs(icsText, targetSource.id);
					if (parsed.events.length === 0) {
						return {
							ok: false,
							message: "No valid VEVENT entries found in .ics payload.",
							data: { imported: 0, updated: 0, skipped: parsed.skipped },
						};
					}

					let imported = 0;
					let updated = 0;

					await mutate(ctx, (cur) => {
						const nextEvents = [...cur.events];
						for (const ev of parsed.events) {
							if (ev.externalUid) {
								const existingIdx = nextEvents.findIndex(
									(e) => e.sourceId === targetSource.id && e.externalUid === ev.externalUid,
								);
								if (existingIdx >= 0) {
									const prev = nextEvents[existingIdx]!;
									nextEvents[existingIdx] = {
										...ev,
										id: prev.id,
										createdAt: prev.createdAt,
									};
									updated++;
									continue;
								}
							}
							nextEvents.push(ev);
							imported++;
						}
						return { ...cur, events: nextEvents };
					});

					return {
						ok: true,
						message: `Imported ${imported} event(s)${updated > 0 ? `, updated ${updated}` : ""} into "${targetSource.name}".`,
						data: { imported, updated, skipped: parsed.skipped },
					};
				},

				async exportIcs(raw: unknown): Promise<CalendarActionResult<{ icsText: string; count: number }>> {
					const data = readNormalized();
					const sourceId =
						raw && typeof raw === "object" && typeof (raw as { sourceId?: unknown }).sourceId === "string"
							? (raw as { sourceId: string }).sourceId.trim() || undefined
							: undefined;
					const filtered = sourceId
						? data.events.filter((ev) => ev.sourceId === sourceId)
						: data.events.filter((ev) => {
								const src = data.sources.find((s) => s.id === ev.sourceId);
								return src ? src.enabled : false;
							});
					const calName = sourceId
						? (data.sources.find((s) => s.id === sourceId)?.name ?? "Pi Roam Calendar")
						: "Pi Roam Calendar";
					const icsText = exportEventsToIcs(filtered, calName);
					return {
						ok: true,
						message: `Exported ${filtered.length} event(s).`,
						data: { icsText, count: filtered.length },
					};
				},

				async saveSettings(raw: unknown, ctx): Promise<CalendarActionResult<{ settings: CalendarSettings }>> {
					if (!raw || typeof raw !== "object") {
						return { ok: false, message: "Invalid settings payload." };
					}
					const next = normalizeSettings(raw as Partial<CalendarSettings>);
					await mutate(ctx, (cur) => ({
						...cur,
						settings: next,
					}));
					return { ok: true, message: "Calendar settings saved.", data: { settings: next } };
				},
			};
		},
	});
});
