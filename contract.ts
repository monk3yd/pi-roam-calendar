import { type IdOf, method, obj, participant, str, unknown, viewer } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { calendarPlugin } from "./plugin.ts";

export type CalendarSourceKind = "local" | "ics_url" | "google" | "outlook" | "caldav";

export type RecurrenceFreq = "daily" | "weekly" | "monthly" | "yearly";

export type Weekday = "SU" | "MO" | "TU" | "WE" | "TH" | "FR" | "SA";

export type EventStatus = "confirmed" | "tentative" | "cancelled";

export type CalendarViewMode = "month" | "week" | "agenda";

export interface RecurrenceRule {
	freq: RecurrenceFreq;
	interval?: number;
	/** ISO date (`YYYY-MM-DD`) or ISO-8601 UTC timestamp (inclusive upper bound). */
	until?: string;
	/** Maximum number of occurrences. */
	count?: number;
	/** Weekdays for weekly recurrence (e.g. ["MO", "WE", "FR"]). */
	byDay?: Weekday[];
}

export interface CalendarSource {
	id: string;
	name: string;
	kind: CalendarSourceKind;
	color: string;
	enabled: boolean;
	readOnly: boolean;
	/** For `ics_url` (or future remote connectors). */
	url?: string;
	/** Background sync interval in minutes for external feeds. */
	refreshMinutes?: number;
	lastSyncedAt?: string;
	lastError?: string;
}

export interface CalendarEvent {
	id: string;
	sourceId: string;
	/** Stable external identifier (e.g. iCalendar UID or future Google/Outlook event ID). */
	externalUid?: string;
	title: string;
	description?: string;
	location?: string;
	allDay: boolean;
	/** ISO-8601 UTC timestamp for timed events, or `YYYY-MM-DD` for all-day events. */
	start: string;
	/** ISO-8601 UTC timestamp for timed events, or exclusive `YYYY-MM-DD` for all-day events. */
	end: string;
	/** Optional hex color override; defaults to the owning source's color. */
	color?: string;
	recurrence?: RecurrenceRule;
	status?: EventStatus;
	createdAt: string;
	updatedAt: string;
}

/** A concrete expanded instance of a `CalendarEvent` within a queried date window. */
export interface CalendarOccurrence {
	occurrenceId: string;
	eventId: string;
	sourceId: string;
	sourceName: string;
	sourceKind: CalendarSourceKind;
	readOnly: boolean;
	title: string;
	description?: string;
	location?: string;
	allDay: boolean;
	start: string;
	end: string;
	color: string;
	status: EventStatus;
	recurring: boolean;
	recurrence?: RecurrenceRule;
}

export interface FreeSlot {
	start: string;
	end: string;
	durationMinutes: number;
}

export interface ConnectorDescriptor {
	kind: CalendarSourceKind;
	label: string;
	description: string;
	available: boolean;
	supportsWrite: boolean;
}

export interface CalendarSettings {
	defaultView: CalendarViewMode;
	/** 0 = Sunday, 1 = Monday */
	weekStartsOn: 0 | 1;
	defaultDurationMinutes: number;
	workStartHour: number;
	workEndHour: number;
}

export interface CalendarData {
	sources: CalendarSource[];
	events: CalendarEvent[];
	settings: CalendarSettings;
	connectors: ConnectorDescriptor[];
}

export interface CalendarActionResult<T = undefined> {
	ok: boolean;
	message: string;
	data?: T;
}

export const CalendarHubView = calendarPlugin.view("hub");

export const CalendarHubKind = calendarPlugin.thing("hub", {
	version: 1,
	state: {
		data: unknown(),
	},
	methods: {
		addEvent: method(unknown(), unknown()),
		updateEvent: method(unknown(), unknown()),
		removeEvent: method(obj({ id: str() }), unknown()),
		addSource: method(unknown(), unknown()),
		updateSource: method(unknown(), unknown()),
		removeSource: method(obj({ id: str() }), unknown()),
		syncSources: method(unknown(), unknown()),
		importIcs: method(unknown(), unknown()),
		exportIcs: method(unknown(), unknown()),
		saveSettings: method(unknown(), unknown()),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["data", "exportIcs"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			gives: [
				"read",
				"addEvent",
				"updateEvent",
				"removeEvent",
				"addSource",
				"updateSource",
				"removeSource",
				"syncSources",
				"importIcs",
				"saveSettings",
			],
			atLeast: participant,
		},
	},
	input: obj({}),
	seed: { name: "Calendar", input: {} },
});

export type CalendarHubId = IdOf<typeof CalendarHubKind>;

export const CalendarHubId = str<CalendarHubId>();
