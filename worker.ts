// Worker facet for monk3yd.calendar: agent tools for querying schedule, managing events,
// finding free slots, syncing .ics feeds, and @Calendar mention expansion.

import {
	agentTool,
	arr,
	bool,
	type Ctx,
	defineFacet,
	type JsonValue,
	num,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	type Reference,
	str,
	until,
	unknown,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, getThingWith, thingTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { type Budget, thingMention } from "@earendil-works/pi-roam/v1/worker/mentions";
import {
	type CalendarData,
	CalendarHubId,
	CalendarHubKind,
} from "./contract.ts";
import { addDaysUtc, expandEventsInRange, findFreeSlots, formatDateOnlyUtc } from "./model.ts";

const CALENDAR_FROM = `\`calendar\` from ${agentTool(Workspace.name, "things")}({ kind: "monk3yd__calendar__hub" })`;
const ENCODER = new TextEncoder();

const RecurrenceParam = obj({
	freq: oneOf("daily", "weekly", "monthly", "yearly"),
	interval: opt(num()),
	until: opt(str()),
	count: opt(num()),
	byDay: opt(arr(oneOf("SU", "MO", "TU", "WE", "TH", "FR", "SA"))),
});

const EventStatusParam = oneOf("confirmed", "tentative", "cancelled");

function asJson(value: unknown): JsonValue {
	return value as JsonValue;
}

export default defineFacet((_host, self) => {
	thingTools(self, CalendarHubKind, {
		description:
			"Calendar hub: unified Pi Roam calendar for reading schedule, managing events, finding free time slots, and syncing .ics subscriptions.",
		instructions: INSTRUCTIONS,
		tools: () => [read(), add(), update(), remove(), freeSlots(), sources(), sync(), importIcs()],
	});
	thingMention(self, CalendarHubKind, { expand: expandCalendar });
});

const INSTRUCTIONS = [
	`Find the singleton Calendar hub id with ${agentTool(Workspace.name, "things")}({ kind: "monk3yd__calendar__hub" }).`,
	"Use `read` to list expanded occurrences (including recurring events) in a date window; `start` and `end` accept ISO-8601 timestamps or `YYYY-MM-DD` dates.",
	"Use `availability` to find open blocks during working hours before proposing or booking meetings.",
	"Use `add`, `update`, and `remove` for local calendar events (external `.ics` subscription calendars are read-only).",
	"For all-day events, set `allDay: true` and pass `YYYY-MM-DD` for `start` (and optional exclusive `end`, e.g. next day).",
].join("\n");

async function expandCalendar(
	cal: Reference<typeof CalendarHubKind.contract>,
	budget: Budget,
	ctx: Ctx<PiRoamPrincipal>,
) {
	const readable = withTicks(cal, "read");
	if (readable === undefined) return { kind: "unavailable" } as const;
	const data = (await until(readable.data, () => true, ctx)) as CalendarData;

	const now = new Date();
	const start = formatDateOnlyUtc(now);
	const end = formatDateOnlyUtc(addDaysUtc(now, 7));
	const occurrences = expandEventsInRange(data, { start, end });

	if (occurrences.length === 0) {
		return {
			kind: "expanded",
			content: [{ type: "text" as const, text: `Calendar (${start} to ${end}): no upcoming events.` }],
		} as const;
	}

	const head = `Calendar upcoming (${start} to ${end}, ${occurrences.length} event${occurrences.length === 1 ? "" : "s"}):`;
	const lines = occurrences.map((occ) => {
		const when = occ.allDay ? `${occ.start} (all-day)` : `${occ.start} – ${occ.end}`;
		const loc = occ.location ? ` @ ${occ.location}` : "";
		return `- ${when}: ${occ.title}${loc} [${occ.sourceName}] (eventId: ${occ.eventId})`;
	});

	const kept: string[] = [];
	let bytes = ENCODER.encode(head).length;
	for (const line of lines) {
		bytes += ENCODER.encode(line).length + 1;
		if (bytes > budget.bytes || kept.length === budget.lines - 1) break;
		kept.push(line);
	}
	const content = [{ type: "text" as const, text: `${head}\n${kept.join("\n")}` }];
	if (kept.length === lines.length) return { kind: "expanded", content } as const;
	const cut = `${lines.length - kept.length} more events; ${agentTool(CalendarHubKind.name, "read")} queries the full range`;
	return { kind: "expanded", content, cut } as const;
}

function read() {
	return defineTool({
		name: "read",
		description:
			`Reads expanded calendar occurrences within [start, end) (${CALENDAR_FROM}). ` +
			"Defaults to today through +14 days if start/end are omitted. Answers `{ start, end, occurrences, sources }`.",
		parameters: obj({
			calendar: CalendarHubId,
			start: opt(str()),
			end: opt(str()),
			sourceId: opt(str()),
			query: opt(str()),
			includeDisabled: opt(bool()),
		}),
		structuredOutputSchema: unknown(),
		execute: async ({ calendar, start, end, sourceId, query, includeDisabled }, _api, context) => {
			const res = await chord(async (ctx) => {
				const ref = await getThingWith(CalendarHubKind, calendar, "read", ctx);
				const data = (await until(ref.data, () => true, ctx)) as CalendarData;
				const today = new Date();
				const effectiveStart = start?.trim() || formatDateOnlyUtc(today);
				const effectiveEnd = end?.trim() || formatDateOnlyUtc(addDaysUtc(today, 14));
				const occurrences = expandEventsInRange(data, {
					start: effectiveStart,
					end: effectiveEnd,
					sourceIds: sourceId ? [sourceId] : undefined,
					includeDisabled: Boolean(includeDisabled),
					query,
				});
				return {
					start: effectiveStart,
					end: effectiveEnd,
					occurrences,
					sources: data.sources,
				};
			}, context);
			return answered(asJson(res));
		},
	});
}

function add() {
	return defineTool({
		name: "add",
		description:
			`Adds a local event to the Calendar (${CALENDAR_FROM}). ` +
			"Pass ISO-8601 UTC timestamps for timed events or `YYYY-MM-DD` with `allDay: true`. Answers `{ ok, message, data }`.",
		parameters: obj({
			calendar: CalendarHubId,
			title: str({ min: 1, max: 240 }),
			start: str({ min: 4 }),
			end: opt(str()),
			allDay: opt(bool()),
			description: opt(str()),
			location: opt(str()),
			sourceId: opt(str()),
			color: opt(str()),
			recurrence: opt(RecurrenceParam),
			status: opt(EventStatusParam),
		}),
		structuredOutputSchema: unknown(),
		execute: async ({ calendar, ...input }, _api, context) => {
			const result = await chord(
				async (ctx) => (await getThingWith(CalendarHubKind, calendar, "edit", ctx)).addEvent(input, ctx),
				context,
			);
			return answered(asJson(result));
		},
	});
}

function update() {
	return defineTool({
		name: "update",
		description: `Updates an existing local event in the Calendar (${CALENDAR_FROM}) by \`id\`. Answers \`{ ok, message, data }\`.`,
		parameters: obj({
			calendar: CalendarHubId,
			id: str({ min: 1 }),
			title: opt(str({ min: 1, max: 240 })),
			start: opt(str()),
			end: opt(str()),
			allDay: opt(bool()),
			description: opt(str()),
			clearDescription: opt(bool()),
			location: opt(str()),
			clearLocation: opt(bool()),
			sourceId: opt(str()),
			color: opt(str()),
			clearColor: opt(bool()),
			recurrence: opt(RecurrenceParam),
			clearRecurrence: opt(bool()),
			status: opt(EventStatusParam),
		}),
		structuredOutputSchema: unknown(),
		execute: async ({ calendar, ...input }, _api, context) => {
			const result = await chord(
				async (ctx) => (await getThingWith(CalendarHubKind, calendar, "edit", ctx)).updateEvent(input, ctx),
				context,
			);
			return answered(asJson(result));
		},
	});
}

function remove() {
	return defineTool({
		name: "remove",
		description: `Removes a local event from the Calendar (${CALENDAR_FROM}) by \`id\`. Answers \`{ ok, message, data }\`.`,
		parameters: obj({
			calendar: CalendarHubId,
			id: str({ min: 1 }),
		}),
		structuredOutputSchema: unknown(),
		execute: async ({ calendar, id }, _api, context) => {
			const result = await chord(
				async (ctx) => (await getThingWith(CalendarHubKind, calendar, "edit", ctx)).removeEvent({ id }, ctx),
				context,
			);
			return answered(asJson(result));
		},
	});
}

function freeSlots() {
	return defineTool({
		name: "availability",
		description:
			`Finds free time slots during working hours within [start, end) (${CALENDAR_FROM}). ` +
			"Pass `timezoneOffsetMinutes` (e.g. -180 for UTC-3) to align working hours to local time. Answers `{ slots }`.",
		parameters: obj({
			calendar: CalendarHubId,
			start: str({ min: 4 }),
			end: str({ min: 4 }),
			minDurationMinutes: opt(num()),
			workStartHour: opt(num()),
			workEndHour: opt(num()),
			timezoneOffsetMinutes: opt(num()),
		}),
		structuredOutputSchema: unknown(),
		execute: async ({ calendar, ...opts }, _api, context) => {
			const slots = await chord(async (ctx) => {
				const ref = await getThingWith(CalendarHubKind, calendar, "read", ctx);
				const data = (await until(ref.data, () => true, ctx)) as CalendarData;
				return findFreeSlots(data, opts);
			}, context);
			return answered(asJson({ slots }));
		},
	});
}

function sources() {
	return defineTool({
		name: "sources",
		description: `Lists configured calendar sources and available/planned connectors (${CALENDAR_FROM}). Answers \`{ sources, connectors, settings }\`.`,
		parameters: obj({
			calendar: CalendarHubId,
		}),
		structuredOutputSchema: unknown(),
		execute: async ({ calendar }, _api, context) => {
			const res = await chord(async (ctx) => {
				const ref = await getThingWith(CalendarHubKind, calendar, "read", ctx);
				const data = (await until(ref.data, () => true, ctx)) as CalendarData;
				return {
					sources: data.sources,
					connectors: data.connectors,
					settings: data.settings,
				};
			}, context);
			return answered(asJson(res));
		},
	});
}

function sync() {
	return defineTool({
		name: "sync",
		description: `Triggers sync for one or all enabled external calendar subscriptions (${CALENDAR_FROM}). Answers \`{ ok, message, data }\`.`,
		parameters: obj({
			calendar: CalendarHubId,
			sourceId: opt(str()),
		}),
		structuredOutputSchema: unknown(),
		execute: async ({ calendar, sourceId }, _api, context) => {
			const result = await chord(
				async (ctx) => (await getThingWith(CalendarHubKind, calendar, "edit", ctx)).syncSources({ sourceId }, ctx),
				context,
			);
			return answered(asJson(result));
		},
	});
}

function importIcs() {
	return defineTool({
		name: "import",
		description: `Imports an RFC 5545 \`.ics\` string into a local calendar (${CALENDAR_FROM}). Deduplicates by UID if present. Answers \`{ ok, message, data }\`.`,
		parameters: obj({
			calendar: CalendarHubId,
			icsText: str({ min: 10 }),
			sourceId: opt(str()),
		}),
		structuredOutputSchema: unknown(),
		execute: async ({ calendar, icsText, sourceId }, _api, context) => {
			const result = await chord(
				async (ctx) =>
					(await getThingWith(CalendarHubKind, calendar, "edit", ctx)).importIcs({ icsText, sourceId }, ctx),
				context,
			);
			return answered(asJson(result));
		},
	});
}
