import type { CalendarEvent, CalendarSource, CalendarSourceKind, ConnectorDescriptor } from "./contract.ts";
import { parseIcs } from "./ics.ts";
import { sanitizeFeedUrl } from "./model.ts";

export interface ConnectorSyncResult {
	ok: boolean;
	events: CalendarEvent[];
	calendarName?: string;
	error?: string;
}

/**
 * Extensible connector interface for external calendar providers.
 * Today `ics_url` is active; future connectors (`google`, `outlook`, `caldav`) implement this same contract.
 */
export interface CalendarConnector {
	readonly descriptor: ConnectorDescriptor;
	sync(source: CalendarSource, signal?: AbortSignal): Promise<ConnectorSyncResult>;
}

const ICS_FETCH_TIMEOUT_MS = 15_000;
const MAX_ICS_BYTES = 5 * 1024 * 1024; // 5 MiB guard

const icsUrlConnector: CalendarConnector = {
	descriptor: {
		kind: "ics_url",
		label: "iCalendar (.ics) URL",
		description: "Subscribe to any public or secret .ics / webcal:// feed (read-only periodic sync).",
		available: true,
		supportsWrite: false,
	},
	async sync(source: CalendarSource, signal?: AbortSignal): Promise<ConnectorSyncResult> {
		const url = sanitizeFeedUrl(source.url);
		if (!url) {
			return { ok: false, events: [], error: "Invalid or missing feed URL." };
		}

		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(new Error("Feed fetch timed out")), ICS_FETCH_TIMEOUT_MS);
		const onExternalAbort = () => controller.abort(signal?.reason);
		signal?.addEventListener("abort", onExternalAbort, { once: true });

		try {
			const res = await fetch(url, {
				method: "GET",
				headers: {
					Accept: "text/calendar, text/plain;q=0.9, */*;q=0.5",
					"User-Agent": "pi-calendar/0.1.0",
				},
				signal: controller.signal,
			});
			if (!res.ok) {
				return { ok: false, events: [], error: `HTTP ${res.status} ${res.statusText}` };
			}
			const text = await res.text();
			if (text.length > MAX_ICS_BYTES) {
				return { ok: false, events: [], error: "Feed exceeds 5 MiB size limit." };
			}
			const parsed = parseIcs(text, source.id);
			return {
				ok: true,
				events: parsed.events,
				calendarName: parsed.calendarName,
			};
		} catch (err) {
			return {
				ok: false,
				events: [],
				error: err instanceof Error ? err.message : String(err),
			};
		} finally {
			clearTimeout(timeout);
			signal?.removeEventListener("abort", onExternalAbort);
		}
	},
};

function plannedConnector(descriptor: ConnectorDescriptor): CalendarConnector {
	return {
		descriptor,
		async sync(): Promise<ConnectorSyncResult> {
			return {
				ok: false,
				events: [],
				error: `${descriptor.label} connector is not yet configured.`,
			};
		},
	};
}

const REGISTRY: readonly CalendarConnector[] = [
	icsUrlConnector,
	plannedConnector({
		kind: "google",
		label: "Google Calendar",
		description: "Two-way OAuth sync with Google Calendar (planned connector).",
		available: false,
		supportsWrite: true,
	}),
	plannedConnector({
		kind: "outlook",
		label: "Outlook / Microsoft 365",
		description: "Two-way Microsoft Graph sync with Outlook Calendar (planned connector).",
		available: false,
		supportsWrite: true,
	}),
	plannedConnector({
		kind: "caldav",
		label: "CalDAV",
		description: "Two-way CalDAV sync for Radicale, Fastmail, iCloud, and Nextcloud (planned connector).",
		available: false,
		supportsWrite: true,
	}),
];

const CONNECTOR_MAP = new Map<CalendarSourceKind, CalendarConnector>(
	REGISTRY.map((c) => [c.descriptor.kind, c]),
);

export function listConnectorDescriptors(): ConnectorDescriptor[] {
	return REGISTRY.map((c) => ({ ...c.descriptor }));
}

export function getConnector(kind: CalendarSourceKind): CalendarConnector | undefined {
	return CONNECTOR_MAP.get(kind);
}
