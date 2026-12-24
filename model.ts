import type {
	CalendarData,
	CalendarEvent,
	CalendarOccurrence,
	CalendarSettings,
	CalendarSource,
	CalendarSourceKind,
	CalendarViewMode,
	EventStatus,
	FreeSlot,
	RecurrenceFreq,
	RecurrenceRule,
	Weekday,
} from "./contract.ts";

export const DEFAULT_SOURCE_ID = "personal";
export const DEFAULT_REFRESH_MINUTES = 30;
export const MAX_TITLE_LEN = 240;
export const MAX_DESCRIPTION_LEN = 10_000;
export const MAX_LOCATION_LEN = 400;
export const MAX_RECURRENCE_ITERATIONS = 1000;

export const CALENDAR_COLORS = [
	"#4f8cff", // blue
	"#10b981", // emerald
	"#f59e0b", // amber
	"#ef4444", // red
	"#8b5cf6", // violet
	"#ec4899", // pink
	"#06b6d4", // cyan
	"#84cc16", // lime
] as const;

export const WEEKDAYS: readonly Weekday[] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const WEEKDAY_SET = new Set<string>(WEEKDAYS);
const FREQ_SET = new Set<string>(["daily", "weekly", "monthly", "yearly"]);
const STATUS_SET = new Set<string>(["confirmed", "tentative", "cancelled"]);
const VIEW_SET = new Set<string>(["month", "week", "agenda"]);
const SOURCE_KIND_SET = new Set<string>(["local", "ics_url", "google", "outlook", "caldav"]);
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function defaultSettings(): CalendarSettings {
	return {
		defaultView: "month",
		weekStartsOn: 1,
		defaultDurationMinutes: 60,
		workStartHour: 9,
		workEndHour: 18,
	};
}

export function defaultLocalSource(): CalendarSource {
	return {
		id: DEFAULT_SOURCE_ID,
		name: "Personal",
		kind: "local",
		color: CALENDAR_COLORS[0],
		enabled: true,
		readOnly: false,
	};
}

export function defaultCalendarData(connectors: CalendarData["connectors"] = []): CalendarData {
	return {
		sources: [defaultLocalSource()],
		events: [],
		settings: defaultSettings(),
		connectors,
	};
}

export function isDateOnly(value: string): boolean {
	return DATE_ONLY_RE.test(value);
}

export function formatDateOnlyUtc(date: Date): string {
	const y = date.getUTCFullYear();
	const m = String(date.getUTCMonth() + 1).padStart(2, "0");
	const d = String(date.getUTCDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

export function formatDateOnlyLocal(date: Date): string {
	const y = date.getFullYear();
	const m = String(date.getMonth() + 1).padStart(2, "0");
	const d = String(date.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

export function parseDateOnlyUtc(dateStr: string): Date | undefined {
	if (!DATE_ONLY_RE.test(dateStr)) return undefined;
	const [y, m, d] = dateStr.split("-").map(Number);
	if (!y || !m || !d) return undefined;
	const dt = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
	if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return undefined;
	return dt;
}

export function addDaysUtc(date: Date, days: number): Date {
	return new Date(date.getTime() + days * 86_400_000);
}

export function addMonthsUtc(date: Date, months: number): Date {
	const y = date.getUTCFullYear();
	const m = date.getUTCMonth() + months;
	const d = date.getUTCDate();
	const target = new Date(Date.UTC(y, m, 1, date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), 0));
	const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
	target.setUTCDate(Math.min(d, lastDay));
	return target;
}

export function parseTimestampMs(value: string): number | undefined {
	if (DATE_ONLY_RE.test(value)) {
		const dt = parseDateOnlyUtc(value);
		return dt ? dt.getTime() : undefined;
	}
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : undefined;
}

export function sanitizeColor(color: unknown, fallback: string = CALENDAR_COLORS[0]): string {
	if (typeof color === "string" && HEX_COLOR_RE.test(color.trim())) {
		return color.trim().toLowerCase();
	}
	return fallback;
}

export function sanitizeFeedUrl(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	let trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (trimmed.toLowerCase().startsWith("webcal://")) {
		trimmed = `https://${trimmed.slice("webcal://".length)}`;
	}
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
		return parsed.toString();
	} catch {
		return undefined;
	}
}

export function normalizeRecurrence(raw: unknown): RecurrenceRule | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const rec = raw as Partial<RecurrenceRule>;
	if (typeof rec.freq !== "string" || !FREQ_SET.has(rec.freq)) return undefined;
	const intervalRaw = Number(rec.interval ?? 1);
	const interval = Number.isFinite(intervalRaw) && intervalRaw >= 1 ? Math.min(Math.floor(intervalRaw), 365) : 1;
	const rule: RecurrenceRule = {
		freq: rec.freq as RecurrenceFreq,
		interval,
	};
	if (typeof rec.until === "string" && rec.until.trim()) {
		const trimmed = rec.until.trim();
		if (parseTimestampMs(trimmed) !== undefined) {
			rule.until = trimmed;
		}
	}
	if (rec.count !== undefined && rec.count !== null) {
		const c = Number(rec.count);
		if (Number.isFinite(c) && c >= 1) {
			rule.count = Math.min(Math.floor(c), MAX_RECURRENCE_ITERATIONS);
		}
	}
	if (Array.isArray(rec.byDay) && rec.byDay.length > 0) {
		const days = Array.from(
			new Set(rec.byDay.map((d) => String(d).toUpperCase()).filter((d) => WEEKDAY_SET.has(d))),
		) as Weekday[];
		if (days.length > 0) rule.byDay = days;
	}
	return rule;
}

export function normalizeSettings(raw?: Partial<CalendarSettings>): CalendarSettings {
	const base = defaultSettings();
	if (!raw || typeof raw !== "object") return base;
	const defaultView =
		typeof raw.defaultView === "string" && VIEW_SET.has(raw.defaultView)
			? (raw.defaultView as CalendarViewMode)
			: base.defaultView;
	const weekStartsOn: 0 | 1 = raw.weekStartsOn === 0 ? 0 : 1;
	const dur = Number(raw.defaultDurationMinutes);
	const defaultDurationMinutes = Number.isFinite(dur) && dur >= 15 && dur <= 480 ? Math.round(dur) : base.defaultDurationMinutes;
	const ws = Number(raw.workStartHour);
	const we = Number(raw.workEndHour);
	const workStartHour = Number.isFinite(ws) && ws >= 0 && ws <= 23 ? Math.floor(ws) : base.workStartHour;
	const workEndHour = Number.isFinite(we) && we > workStartHour && we <= 24 ? Math.floor(we) : Math.max(workStartHour + 1, base.workEndHour);
	return {
		defaultView,
		weekStartsOn,
		defaultDurationMinutes,
		workStartHour,
		workEndHour,
	};
}

export function normalizeSource(raw: unknown, index: number): CalendarSource | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const s = raw as Partial<CalendarSource>;
	const id = String(s.id ?? "").trim();
	const name = String(s.name ?? "").trim();
	if (!id || !name) return undefined;
	const kind: CalendarSourceKind =
		typeof s.kind === "string" && SOURCE_KIND_SET.has(s.kind) ? (s.kind as CalendarSourceKind) : "local";
	const readOnly = kind === "local" ? false : s.readOnly !== false;
	const url = kind === "ics_url" ? sanitizeFeedUrl(s.url) : typeof s.url === "string" ? s.url : undefined;
	const refreshRaw = Number(s.refreshMinutes ?? DEFAULT_REFRESH_MINUTES);
	const refreshMinutes =
		kind === "ics_url"
			? Number.isFinite(refreshRaw) && refreshRaw >= 5 && refreshRaw <= 1440
				? Math.round(refreshRaw)
				: DEFAULT_REFRESH_MINUTES
			: undefined;
	return {
		id,
		name: name.slice(0, 80),
		kind,
		color: sanitizeColor(s.color, CALENDAR_COLORS[index % CALENDAR_COLORS.length]),
		enabled: s.enabled !== false,
		readOnly,
		url,
		refreshMinutes,
		lastSyncedAt: typeof s.lastSyncedAt === "string" ? s.lastSyncedAt : undefined,
		lastError: typeof s.lastError === "string" ? s.lastError : undefined,
	};
}

export function normalizeEvent(raw: unknown): CalendarEvent | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const e = raw as Partial<CalendarEvent>;
	const id = String(e.id ?? "").trim();
	const title = String(e.title ?? "").trim();
	const sourceId = String(e.sourceId ?? DEFAULT_SOURCE_ID).trim() || DEFAULT_SOURCE_ID;
	if (!id || !title) return undefined;

	const allDay = Boolean(e.allDay);
	let start = String(e.start ?? "").trim();
	let end = String(e.end ?? "").trim();

	if (allDay) {
		if (!isDateOnly(start)) {
			const ms = parseTimestampMs(start);
			if (ms === undefined) return undefined;
			start = formatDateOnlyUtc(new Date(ms));
		}
		if (!end || !isDateOnly(end)) {
			const startDate = parseDateOnlyUtc(start);
			if (!startDate) return undefined;
			end = formatDateOnlyUtc(addDaysUtc(startDate, 1));
		}
		const sMs = parseTimestampMs(start);
		const eMs = parseTimestampMs(end);
		if (sMs === undefined || eMs === undefined) return undefined;
		if (eMs <= sMs) {
			const startDate = parseDateOnlyUtc(start);
			if (!startDate) return undefined;
			end = formatDateOnlyUtc(addDaysUtc(startDate, 1));
		}
	} else {
		const sMs = parseTimestampMs(start);
		if (sMs === undefined) return undefined;
		start = new Date(sMs).toISOString();
		const eMs = end ? parseTimestampMs(end) : undefined;
		if (eMs === undefined || eMs <= sMs) {
			end = new Date(sMs + 3_600_000).toISOString();
		} else {
			end = new Date(eMs).toISOString();
		}
	}

	const nowIso = new Date().toISOString();
	const status: EventStatus =
		typeof e.status === "string" && STATUS_SET.has(e.status) ? (e.status as EventStatus) : "confirmed";

	return {
		id,
		sourceId,
		externalUid: typeof e.externalUid === "string" && e.externalUid.trim() ? e.externalUid.trim() : undefined,
		title: title.slice(0, MAX_TITLE_LEN),
		description:
			typeof e.description === "string" && e.description.trim()
				? e.description.trim().slice(0, MAX_DESCRIPTION_LEN)
				: undefined,
		location:
			typeof e.location === "string" && e.location.trim()
				? e.location.trim().slice(0, MAX_LOCATION_LEN)
				: undefined,
		allDay,
		start,
		end,
		color: typeof e.color === "string" && HEX_COLOR_RE.test(e.color.trim()) ? e.color.trim().toLowerCase() : undefined,
		recurrence: normalizeRecurrence(e.recurrence),
		status,
		createdAt: typeof e.createdAt === "string" && e.createdAt ? e.createdAt : nowIso,
		updatedAt: typeof e.updatedAt === "string" && e.updatedAt ? e.updatedAt : nowIso,
	};
}

export function normalizeCalendarData(
	raw: Partial<CalendarData> | undefined,
	connectors: CalendarData["connectors"],
): CalendarData {
	const rawSources = Array.isArray(raw?.sources) ? raw.sources : [];
	const sources: CalendarSource[] = [];
	const seenIds = new Set<string>();
	for (let i = 0; i < rawSources.length; i++) {
		const normalized = normalizeSource(rawSources[i], i);
		if (!normalized || seenIds.has(normalized.id)) continue;
		seenIds.add(normalized.id);
		sources.push(normalized);
	}
	if (!sources.some((s) => s.kind === "local")) {
		sources.unshift(defaultLocalSource());
		seenIds.add(DEFAULT_SOURCE_ID);
	}

	const rawEvents = Array.isArray(raw?.events) ? raw.events : [];
	const events: CalendarEvent[] = [];
	const seenEvents = new Set<string>();
	for (const item of rawEvents) {
		const ev = normalizeEvent(item);
		if (!ev || seenEvents.has(ev.id)) continue;
		if (!seenIds.has(ev.sourceId)) continue;
		seenEvents.add(ev.id);
		events.push(ev);
	}

	return {
		sources,
		events,
		settings: normalizeSettings(raw?.settings),
		connectors,
	};
}

function makeOccurrence(
	ev: CalendarEvent,
	source: CalendarSource,
	occStartMs: number,
	occEndMs: number,
	index: number,
): CalendarOccurrence {
	const start = ev.allDay ? formatDateOnlyUtc(new Date(occStartMs)) : new Date(occStartMs).toISOString();
	const end = ev.allDay ? formatDateOnlyUtc(new Date(occEndMs)) : new Date(occEndMs).toISOString();
	return {
		occurrenceId: ev.recurrence ? `${ev.id}#${index}` : ev.id,
		eventId: ev.id,
		sourceId: source.id,
		sourceName: source.name,
		sourceKind: source.kind,
		readOnly: source.readOnly,
		title: ev.title,
		description: ev.description,
		location: ev.location,
		allDay: ev.allDay,
		start,
		end,
		color: ev.color ?? source.color,
		status: ev.status ?? "confirmed",
		recurring: Boolean(ev.recurrence),
		recurrence: ev.recurrence,
	};
}

export interface ExpandRangeOptions {
	/** Inclusive range start (ISO-8601 or `YYYY-MM-DD`). */
	start: string;
	/** Exclusive range end (ISO-8601 or `YYYY-MM-DD`). */
	end: string;
	/** Optional subset of source IDs. If omitted, uses all enabled sources. */
	sourceIds?: readonly string[];
	/** Include disabled sources when true. */
	includeDisabled?: boolean;
	/** Optional case-insensitive search query on title, description, location. */
	query?: string;
}

/**
 * Expands single and recurring events into concrete occurrences overlapping `[start, end)`.
 */
export function expandEventsInRange(data: CalendarData, options: ExpandRangeOptions): CalendarOccurrence[] {
	const rangeStartMs = parseTimestampMs(options.start);
	const rangeEndMs = parseTimestampMs(options.end);
	if (rangeStartMs === undefined || rangeEndMs === undefined || rangeEndMs <= rangeStartMs) {
		return [];
	}

	const sourceMap = new Map<string, CalendarSource>();
	const allowedSources = options.sourceIds ? new Set(options.sourceIds) : undefined;
	for (const s of data.sources) {
		if (allowedSources && !allowedSources.has(s.id)) continue;
		if (!allowedSources && !options.includeDisabled && !s.enabled) continue;
		sourceMap.set(s.id, s);
	}

	const query = options.query?.trim().toLowerCase() ?? "";
	const results: CalendarOccurrence[] = [];

	for (const ev of data.events) {
		const source = sourceMap.get(ev.sourceId);
		if (!source) continue;
		if (query) {
			const hay = `${ev.title} ${ev.description ?? ""} ${ev.location ?? ""}`.toLowerCase();
			if (!hay.includes(query)) continue;
		}

		const baseStartMs = parseTimestampMs(ev.start);
		const baseEndMs = parseTimestampMs(ev.end);
		if (baseStartMs === undefined || baseEndMs === undefined) continue;
		const durationMs = Math.max(ev.allDay ? 86_400_000 : 60_000, baseEndMs - baseStartMs);

		if (!ev.recurrence) {
			if (baseEndMs > rangeStartMs && baseStartMs < rangeEndMs) {
				results.push(makeOccurrence(ev, source, baseStartMs, baseEndMs, 0));
			}
			continue;
		}

		const rule = ev.recurrence;
		const interval = Math.max(1, rule.interval ?? 1);
		let untilMs = rangeEndMs;
		if (rule.until) {
			const parsedUntil = parseTimestampMs(rule.until);
			if (parsedUntil !== undefined) {
				// Date-only until is inclusive of that full day.
				const inclusiveUntil = isDateOnly(rule.until) ? parsedUntil + 86_400_000 : parsedUntil + 1;
				untilMs = Math.min(untilMs, inclusiveUntil);
			}
		}
		const maxCount = rule.count ?? MAX_RECURRENCE_ITERATIONS;

		if (rule.freq === "weekly" && rule.byDay && rule.byDay.length > 0) {
			const baseDate = new Date(baseStartMs);
			const baseWeekday = baseDate.getUTCDay();
			// Start of the base week (Sunday 00:00 + time-of-day of baseStart)
			const weekAnchorMs = baseStartMs - baseWeekday * 86_400_000;
			const targetDays = rule.byDay
				.map((d) => WEEKDAYS.indexOf(d))
				.filter((n) => n >= 0)
				.sort((a, b) => a - b);

			let emitted = 0;
			for (let weekIdx = 0; weekIdx < MAX_RECURRENCE_ITERATIONS; weekIdx++) {
				const weekStartMs = weekAnchorMs + weekIdx * interval * 7 * 86_400_000;
				if (weekStartMs >= untilMs) break;
				for (const dayOfWeek of targetDays) {
					const occStartMs = weekStartMs + dayOfWeek * 86_400_000;
					if (occStartMs < baseStartMs) continue;
					if (occStartMs >= untilMs) break;
					emitted++;
					if (emitted > maxCount) break;
					const occEndMs = occStartMs + durationMs;
					if (occEndMs > rangeStartMs && occStartMs < rangeEndMs) {
						results.push(makeOccurrence(ev, source, occStartMs, occEndMs, emitted - 1));
					}
				}
				if (emitted >= maxCount) break;
			}
		} else {
			let current = new Date(baseStartMs);
			for (let i = 0; i < Math.min(maxCount, MAX_RECURRENCE_ITERATIONS); i++) {
				const occStartMs = current.getTime();
				if (occStartMs >= untilMs) break;
				const occEndMs = occStartMs + durationMs;
				if (occEndMs > rangeStartMs && occStartMs < rangeEndMs) {
					results.push(makeOccurrence(ev, source, occStartMs, occEndMs, i));
				}
				if (rule.freq === "daily") {
					current = addDaysUtc(current, interval);
				} else if (rule.freq === "weekly") {
					current = addDaysUtc(current, interval * 7);
				} else if (rule.freq === "monthly") {
					current = addMonthsUtc(new Date(baseStartMs), (i + 1) * interval);
				} else {
					current = addMonthsUtc(new Date(baseStartMs), (i + 1) * interval * 12);
				}
			}
		}
	}

	results.sort((a, b) => {
		const aMs = parseTimestampMs(a.start) ?? 0;
		const bMs = parseTimestampMs(b.start) ?? 0;
		if (aMs !== bMs) return aMs - bMs;
		if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
		return a.title.localeCompare(b.title);
	});

	return results;
}

export interface FindFreeSlotsOptions {
	start: string;
	end: string;
	minDurationMinutes?: number;
	workStartHour?: number;
	workEndHour?: number;
	/** Offset in minutes to add to UTC to get local wall-clock time (e.g. -180 for UTC-3). Default 0 (UTC). */
	timezoneOffsetMinutes?: number;
}

/**
 * Finds free time blocks within `[start, end)` during working hours, avoiding non-cancelled busy events.
 */
export function findFreeSlots(data: CalendarData, options: FindFreeSlotsOptions): FreeSlot[] {
	const rangeStartMs = parseTimestampMs(options.start);
	const rangeEndMs = parseTimestampMs(options.end);
	if (rangeStartMs === undefined || rangeEndMs === undefined || rangeEndMs <= rangeStartMs) {
		return [];
	}

	const minDurMs = Math.max(5, options.minDurationMinutes ?? 30) * 60_000;
	const workStartHour = options.workStartHour ?? data.settings.workStartHour;
	const workEndHour = options.workEndHour ?? data.settings.workEndHour;
	const tzOffsetMs = (options.timezoneOffsetMinutes ?? 0) * 60_000;

	const occurrences = expandEventsInRange(data, {
		start: new Date(rangeStartMs).toISOString(),
		end: new Date(rangeEndMs).toISOString(),
	}).filter((occ) => occ.status !== "cancelled");

	// Build busy intervals in UTC ms.
	const busy: Array<[number, number]> = [];
	for (const occ of occurrences) {
		const s = parseTimestampMs(occ.start);
		const e = parseTimestampMs(occ.end);
		if (s === undefined || e === undefined) continue;
		if (occ.allDay) {
			// Shift date-only UTC boundary into the caller's timezone day boundary.
			busy.push([s - tzOffsetMs, e - tzOffsetMs]);
		} else {
			busy.push([s, e]);
		}
	}
	busy.sort((a, b) => a[0] - b[0]);

	// Merge overlapping busy intervals.
	const merged: Array<[number, number]> = [];
	for (const [s, e] of busy) {
		const last = merged[merged.length - 1];
		if (!last || s > last[1]) {
			merged.push([s, e]);
		} else if (e > last[1]) {
			last[1] = e;
		}
	}

	// Iterate local calendar days covering [rangeStartMs, rangeEndMs) and subtract busy blocks from each day's working window.
	const localStart = new Date(rangeStartMs + tzOffsetMs);
	const dayCursor = new Date(Date.UTC(localStart.getUTCFullYear(), localStart.getUTCMonth(), localStart.getUTCDate()));
	const slots: FreeSlot[] = [];

	for (let guard = 0; guard < 366; guard++) {
		const localDayStartMs = dayCursor.getTime();
		const windowStartUtc = Math.max(rangeStartMs, localDayStartMs + workStartHour * 3_600_000 - tzOffsetMs);
		const windowEndUtc = Math.min(rangeEndMs, localDayStartMs + workEndHour * 3_600_000 - tzOffsetMs);

		if (localDayStartMs - tzOffsetMs >= rangeEndMs) break;

		if (windowEndUtc > windowStartUtc) {
			let cursor = windowStartUtc;
			for (const [bs, be] of merged) {
				if (be <= cursor) continue;
				if (bs >= windowEndUtc) break;
				if (bs > cursor && bs - cursor >= minDurMs) {
					slots.push({
						start: new Date(cursor).toISOString(),
						end: new Date(bs).toISOString(),
						durationMinutes: Math.round((bs - cursor) / 60_000),
					});
				}
				cursor = Math.max(cursor, Math.min(be, windowEndUtc));
			}
			if (windowEndUtc - cursor >= minDurMs) {
				slots.push({
					start: new Date(cursor).toISOString(),
					end: new Date(windowEndUtc).toISOString(),
					durationMinutes: Math.round((windowEndUtc - cursor) / 60_000),
				});
			}
		}

		dayCursor.setUTCDate(dayCursor.getUTCDate() + 1);
	}

	return slots;
}
