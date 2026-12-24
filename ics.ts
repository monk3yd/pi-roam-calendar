import crypto from "node:crypto";
import type { CalendarEvent, EventStatus, RecurrenceRule, Weekday } from "./contract.ts";
import { addDaysUtc, formatDateOnlyUtc, isDateOnly, normalizeRecurrence, parseDateOnlyUtc, WEEKDAYS } from "./model.ts";

export interface ParsedIcsResult {
	calendarName?: string;
	events: CalendarEvent[];
	skipped: number;
}

function unfoldLines(icsText: string): string[] {
	const normalized = icsText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	const rawLines = normalized.split("\n");
	const lines: string[] = [];
	for (const line of rawLines) {
		if ((line.startsWith(" ") || line.startsWith("\t")) && lines.length > 0) {
			lines[lines.length - 1] += line.slice(1);
		} else if (line.length > 0) {
			lines.push(line);
		}
	}
	return lines;
}

function unescapeIcsText(raw: string): string {
	return raw
		.replace(/\\n/gi, "\n")
		.replace(/\\,/g, ",")
		.replace(/\\;/g, ";")
		.replace(/\\\\/g, "\\");
}

function escapeIcsText(raw: string): string {
	return raw
		.replace(/\\/g, "\\\\")
		.replace(/;/g, "\\;")
		.replace(/,/g, "\\,")
		.replace(/\r\n|\r|\n/g, "\\n");
}

function foldIcsLine(line: string): string {
	const maxLen = 73;
	if (line.length <= maxLen) return line;
	const parts: string[] = [];
	let i = 0;
	while (i < line.length) {
		const chunkLen = i === 0 ? maxLen : maxLen - 1;
		const chunk = line.slice(i, i + chunkLen);
		parts.push(i === 0 ? chunk : ` ${chunk}`);
		i += chunkLen;
	}
	return parts.join("\r\n");
}

interface ParsedProp {
	name: string;
	params: Record<string, string>;
	value: string;
}

function parsePropertyLine(line: string): ParsedProp | undefined {
	let colonIdx = -1;
	let inQuotes = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === '"') inQuotes = !inQuotes;
		else if (ch === ":" && !inQuotes) {
			colonIdx = i;
			break;
		}
	}
	if (colonIdx <= 0) return undefined;
	const left = line.slice(0, colonIdx);
	const value = line.slice(colonIdx + 1);
	const segments = left.split(";");
	const name = (segments[0] ?? "").trim().toUpperCase();
	if (!name) return undefined;
	const params: Record<string, string> = {};
	for (let i = 1; i < segments.length; i++) {
		const seg = segments[i] ?? "";
		const eq = seg.indexOf("=");
		if (eq > 0) {
			const k = seg.slice(0, eq).trim().toUpperCase();
			const v = seg.slice(eq + 1).trim().replace(/^"|"$/g, "");
			params[k] = v;
		}
	}
	return { name, params, value };
}

function parseIcsDateTime(
	value: string,
	params: Record<string, string>,
): { value: string; allDay: boolean } | undefined {
	const trimmed = value.trim();
	const isDateParam = params.VALUE?.toUpperCase() === "DATE";

	// YYYYMMDD
	const dateMatch = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
	if (dateMatch || (isDateParam && /^(\d{4})-(\d{2})-(\d{2})$/.test(trimmed))) {
		if (dateMatch) {
			return { value: `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`, allDay: true };
		}
		return { value: trimmed, allDay: true };
	}

	// YYYYMMDDTHHMMSS(Z)?
	const dtMatch = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i.exec(trimmed);
	if (dtMatch) {
		const [, y, m, d, hh, mm, ss, z] = dtMatch;
		if (z) {
			const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)));
			if (Number.isNaN(dt.getTime())) return undefined;
			return { value: dt.toISOString(), allDay: false };
		}
		const tzid = params.TZID;
		if (tzid) {
			const resolved = resolveZonedToUtc(Number(y), Number(m), Number(d), Number(hh), Number(mm), Number(ss), tzid);
			if (resolved) return { value: resolved.toISOString(), allDay: false };
		}
		// Floating local time: interpret as UTC fallback if no TZID.
		const dt = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)));
		if (Number.isNaN(dt.getTime())) return undefined;
		return { value: dt.toISOString(), allDay: false };
	}

	// ISO-8601 fallback
	const parsed = Date.parse(trimmed);
	if (Number.isFinite(parsed)) {
		return { value: new Date(parsed).toISOString(), allDay: false };
	}
	return undefined;
}

/**
 * Converts a wall-clock date/time in an IANA timezone to a UTC Date using Intl.DateTimeFormat.
 */
function resolveZonedToUtc(
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	second: number,
	tzid: string,
): Date | undefined {
	try {
		const guessUtc = Date.UTC(year, month - 1, day, hour, minute, second);
		const dtf = new Intl.DateTimeFormat("en-US", {
			timeZone: tzid,
			hour12: false,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		});
		const parts = dtf.formatToParts(new Date(guessUtc));
		const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
		const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
		const offsetMs = asUtc - guessUtc;
		return new Date(guessUtc - offsetMs);
	} catch {
		return undefined;
	}
}

function parseIcsDurationMs(raw: string): number | undefined {
	const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(raw.trim());
	if (!m) return undefined;
	const sign = m[1] === "-" ? -1 : 1;
	const weeks = Number(m[2] ?? 0);
	const days = Number(m[3] ?? 0);
	const hours = Number(m[4] ?? 0);
	const mins = Number(m[5] ?? 0);
	const secs = Number(m[6] ?? 0);
	const totalMs = ((((weeks * 7 + days) * 24 + hours) * 60 + mins) * 60 + secs) * 1000;
	return totalMs > 0 ? sign * totalMs : undefined;
}

function parseRRule(raw: string): RecurrenceRule | undefined {
	const parts = raw.trim().split(";");
	const map: Record<string, string> = {};
	for (const p of parts) {
		const eq = p.indexOf("=");
		if (eq > 0) {
			map[p.slice(0, eq).trim().toUpperCase()] = p.slice(eq + 1).trim();
		}
	}
	const freqRaw = map.FREQ?.toLowerCase();
	if (!freqRaw || !["daily", "weekly", "monthly", "yearly"].includes(freqRaw)) return undefined;
	const interval = map.INTERVAL ? Number(map.INTERVAL) : 1;
	const count = map.COUNT ? Number(map.COUNT) : undefined;
	let until: string | undefined;
	if (map.UNTIL) {
		const parsedUntil = parseIcsDateTime(map.UNTIL, {});
		if (parsedUntil) until = parsedUntil.value;
	}
	let byDay: Weekday[] | undefined;
	if (map.BYDAY) {
		const days = map.BYDAY.split(",")
			.map((token) => token.trim().slice(-2).toUpperCase())
			.filter((d): d is Weekday => (WEEKDAYS as readonly string[]).includes(d));
		if (days.length > 0) byDay = days;
	}
	return normalizeRecurrence({
		freq: freqRaw as RecurrenceRule["freq"],
		interval,
		count,
		until,
		byDay,
	});
}

function parseStatus(raw?: string): EventStatus {
	const upper = raw?.trim().toUpperCase();
	if (upper === "TENTATIVE") return "tentative";
	if (upper === "CANCELLED") return "cancelled";
	return "confirmed";
}

/**
 * Parses an RFC 5545 `.ics` string into normalized `CalendarEvent` records owned by `sourceId`.
 */
export function parseIcs(icsText: string, sourceId: string): ParsedIcsResult {
	const lines = unfoldLines(icsText);
	const events: CalendarEvent[] = [];
	let skipped = 0;
	let calendarName: string | undefined;
	let inEvent = false;
	let inSubBlock = 0;
	let props: ParsedProp[] = [];
	const nowIso = new Date().toISOString();

	const flushEvent = () => {
		const byName = new Map<string, ParsedProp>();
		for (const p of props) {
			if (!byName.has(p.name)) byName.set(p.name, p);
		}
		const dtStartProp = byName.get("DTSTART");
		if (!dtStartProp) {
			skipped++;
			return;
		}
		const parsedStart = parseIcsDateTime(dtStartProp.value, dtStartProp.params);
		if (!parsedStart) {
			skipped++;
			return;
		}

		const allDay = parsedStart.allDay;
		let endValue: string | undefined;
		const dtEndProp = byName.get("DTEND");
		if (dtEndProp) {
			const parsedEnd = parseIcsDateTime(dtEndProp.value, dtEndProp.params);
			if (parsedEnd) endValue = parsedEnd.value;
		} else {
			const durProp = byName.get("DURATION");
			if (durProp) {
				const durMs = parseIcsDurationMs(durProp.value);
				if (durMs && durMs > 0) {
					if (allDay) {
						const startDt = parseDateOnlyUtc(parsedStart.value);
						if (startDt) {
							const days = Math.max(1, Math.round(durMs / 86_400_000));
							endValue = formatDateOnlyUtc(addDaysUtc(startDt, days));
						}
					} else {
						const startMs = Date.parse(parsedStart.value);
						endValue = new Date(startMs + durMs).toISOString();
					}
				}
			}
		}

		if (!endValue) {
			if (allDay) {
				const startDt = parseDateOnlyUtc(parsedStart.value);
				endValue = startDt ? formatDateOnlyUtc(addDaysUtc(startDt, 1)) : parsedStart.value;
			} else {
				endValue = new Date(Date.parse(parsedStart.value) + 3_600_000).toISOString();
			}
		}

		const title = unescapeIcsText(byName.get("SUMMARY")?.value ?? "").trim() || "(Untitled event)";
		const description = unescapeIcsText(byName.get("DESCRIPTION")?.value ?? "").trim() || undefined;
		const location = unescapeIcsText(byName.get("LOCATION")?.value ?? "").trim() || undefined;
		const externalUid = byName.get("UID")?.value.trim() || undefined;
		const recurrence = byName.get("RRULE") ? parseRRule(byName.get("RRULE")!.value) : undefined;
		const status = parseStatus(byName.get("STATUS")?.value);

		events.push({
			id: crypto.randomUUID(),
			sourceId,
			externalUid,
			title,
			description,
			location,
			allDay,
			start: parsedStart.value,
			end: endValue,
			recurrence,
			status,
			createdAt: nowIso,
			updatedAt: nowIso,
		});
	};

	for (const line of lines) {
		const upper = line.trim().toUpperCase();
		if (!inEvent) {
			if (upper === "BEGIN:VEVENT") {
				inEvent = true;
				inSubBlock = 0;
				props = [];
			} else if (upper.startsWith("X-WR-CALNAME:")) {
				const parsed = parsePropertyLine(line);
				if (parsed?.value) calendarName = unescapeIcsText(parsed.value).trim();
			}
			continue;
		}

		if (upper.startsWith("BEGIN:")) {
			inSubBlock++;
			continue;
		}
		if (upper === "END:VEVENT" && inSubBlock === 0) {
			flushEvent();
			inEvent = false;
			props = [];
			continue;
		}
		if (upper.startsWith("END:") && inSubBlock > 0) {
			inSubBlock--;
			continue;
		}
		if (inSubBlock === 0) {
			const prop = parsePropertyLine(line);
			if (prop) props.push(prop);
		}
	}

	return { calendarName, events, skipped };
}

function formatIcsUtc(iso: string): string {
	const d = new Date(iso);
	const pad = (n: number) => String(n).padStart(2, "0");
	return (
		`${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
		`T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
	);
}

function formatIcsDateOnly(ymd: string): string {
	return ymd.replace(/-/g, "");
}

function serializeRRule(rule: RecurrenceRule): string {
	const parts = [`FREQ=${rule.freq.toUpperCase()}`];
	if (rule.interval && rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
	if (rule.count) parts.push(`COUNT=${rule.count}`);
	if (rule.until) {
		if (isDateOnly(rule.until)) {
			parts.push(`UNTIL=${formatIcsDateOnly(rule.until)}`);
		} else {
			parts.push(`UNTIL=${formatIcsUtc(rule.until)}`);
		}
	}
	if (rule.byDay && rule.byDay.length > 0) {
		parts.push(`BYDAY=${rule.byDay.join(",")}`);
	}
	return parts.join(";");
}

/**
 * Serializes `CalendarEvent` items into a valid RFC 5545 `.ics` document.
 */
export function exportEventsToIcs(events: readonly CalendarEvent[], calendarName = "Pi Roam Calendar"): string {
	const lines: string[] = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//monk3yd//pi-calendar//EN",
		"CALSCALE:GREGORIAN",
		`X-WR-CALNAME:${escapeIcsText(calendarName)}`,
	];

	const dtStamp = formatIcsUtc(new Date().toISOString());

	for (const ev of events) {
		lines.push("BEGIN:VEVENT");
		lines.push(`UID:${ev.externalUid ?? `${ev.id}@pi-calendar.local`}`);
		lines.push(`DTSTAMP:${dtStamp}`);
		if (ev.allDay) {
			lines.push(`DTSTART;VALUE=DATE:${formatIcsDateOnly(ev.start)}`);
			lines.push(`DTEND;VALUE=DATE:${formatIcsDateOnly(ev.end)}`);
		} else {
			lines.push(`DTSTART:${formatIcsUtc(ev.start)}`);
			lines.push(`DTEND:${formatIcsUtc(ev.end)}`);
		}
		lines.push(`SUMMARY:${escapeIcsText(ev.title)}`);
		if (ev.description) lines.push(`DESCRIPTION:${escapeIcsText(ev.description)}`);
		if (ev.location) lines.push(`LOCATION:${escapeIcsText(ev.location)}`);
		if (ev.status) lines.push(`STATUS:${ev.status.toUpperCase()}`);
		if (ev.recurrence) lines.push(`RRULE:${serializeRRule(ev.recurrence)}`);
		lines.push("END:VEVENT");
	}

	lines.push("END:VCALENDAR");
	return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}
