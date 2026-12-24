import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { listConnectorDescriptors } from "../connectors.ts";
import { type CalendarActionResult, type CalendarData, type CalendarEvent, CalendarHubKind } from "../contract.ts";
import { exportEventsToIcs, parseIcs } from "../ics.ts";
import { defaultCalendarData, expandEventsInRange, findFreeSlots } from "../model.ts";
import { calendarPlugin } from "../plugin.ts";
import calendarServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

describe("model: recurrence & free slots", () => {
	it("expands weekly byDay recurring events within range", () => {
		const data = defaultCalendarData(listConnectorDescriptors());
		data.events.push({
			id: "ev-standup",
			sourceId: "personal",
			title: "Standup",
			allDay: false,
			start: "2026-12-21T13:00:00.000Z", // Monday
			end: "2026-12-21T13:30:00.000Z",
			recurrence: {
				freq: "weekly",
				interval: 1,
				byDay: ["MO", "WE", "FR"],
				count: 5,
			},
			status: "confirmed",
			createdAt: "2026-12-01T00:00:00.000Z",
			updatedAt: "2026-12-01T00:00:00.000Z",
		});

		const occs = expandEventsInRange(data, {
			start: "2026-12-21T00:00:00.000Z",
			end: "2027-01-01T00:00:00.000Z",
		});

		assert.equal(occs.length, 5);
		assert.deepEqual(
			occs.map((o) => o.start.slice(0, 10)),
			["2026-12-21", "2026-12-23", "2026-12-25", "2026-12-28", "2026-12-30"],
		);
	});

	it("finds free slots during working hours avoiding confirmed events", () => {
		const data = defaultCalendarData(listConnectorDescriptors());
		data.events.push(
			{
				id: "ev-1",
				sourceId: "personal",
				title: "Morning Sync",
				allDay: false,
				start: "2026-12-24T10:00:00.000Z",
				end: "2026-12-24T11:30:00.000Z",
				status: "confirmed",
				createdAt: "2026-12-01T00:00:00.000Z",
				updatedAt: "2026-12-01T00:00:00.000Z",
			},
			{
				id: "ev-cancelled",
				sourceId: "personal",
				title: "Cancelled",
				allDay: false,
				start: "2026-12-24T14:00:00.000Z",
				end: "2026-12-24T15:00:00.000Z",
				status: "cancelled",
				createdAt: "2026-12-01T00:00:00.000Z",
				updatedAt: "2026-12-01T00:00:00.000Z",
			},
		);

		const slots = findFreeSlots(data, {
			start: "2026-12-24T00:00:00.000Z",
			end: "2026-12-25T00:00:00.000Z",
			workStartHour: 9,
			workEndHour: 17,
			minDurationMinutes: 45,
		});

		assert.equal(slots.length, 2);
		assert.equal(slots[0]?.start, "2026-12-24T09:00:00.000Z");
		assert.equal(slots[0]?.end, "2026-12-24T10:00:00.000Z");
		assert.equal(slots[0]?.durationMinutes, 60);
		assert.equal(slots[1]?.start, "2026-12-24T11:30:00.000Z");
		assert.equal(slots[1]?.end, "2026-12-24T17:00:00.000Z");
		assert.equal(slots[1]?.durationMinutes, 330);
	});
});

describe("ics: parse and export", () => {
	it("parses folded lines, all-day events, RRULE, and round-trips cleanly", () => {
		const sample = [
			"BEGIN:VCALENDAR",
			"VERSION:2.0",
			"X-WR-CALNAME:Demo Feed",
			"BEGIN:VEVENT",
			"UID:evt-1@example.com",
			"DTSTART;VALUE=DATE:20261225",
			"DTEND;VALUE=DATE:20261226",
			"SUMMARY:Christmas\\, Day",
			"DESCRIPTION:Line 1\\nLine",
			"  2 continued",
			"LOCATION:Home",
			"END:VEVENT",
			"BEGIN:VEVENT",
			"UID:evt-2@example.com",
			"DTSTART:20261226T150000Z",
			"DURATION:PT45M",
			"SUMMARY:Review",
			"RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=SA;COUNT=3",
			"END:VEVENT",
			"END:VCALENDAR",
		].join("\r\n");

		const parsed = parseIcs(sample, "personal");
		assert.equal(parsed.calendarName, "Demo Feed");
		assert.equal(parsed.events.length, 2);
		assert.equal(parsed.skipped, 0);

		const first = parsed.events[0]!;
		assert.equal(first.title, "Christmas, Day");
		assert.equal(first.allDay, true);
		assert.equal(first.start, "2026-12-25");
		assert.equal(first.end, "2026-12-26");
		assert.equal(first.description, "Line 1\nLine 2 continued");

		const second = parsed.events[1]!;
		assert.equal(second.allDay, false);
		assert.equal(second.start, "2026-12-26T15:00:00.000Z");
		assert.equal(second.end, "2026-12-26T15:45:00.000Z");
		assert.equal(second.recurrence?.freq, "weekly");
		assert.equal(second.recurrence?.interval, 2);
		assert.deepEqual(second.recurrence?.byDay, ["SA"]);

		const exported = exportEventsToIcs(parsed.events, "Roundtrip");
		const reparsed = parseIcs(exported, "personal");
		assert.equal(reparsed.events.length, 2);
		assert.equal(reparsed.events[0]?.title, "Christmas, Day");
		assert.equal(reparsed.events[1]?.recurrence?.freq, "weekly");
	});
});

describe("server: CalendarHubKind", () => {
	let k: KindServer<typeof CalendarHubKind>;
	beforeEach(async () => {
		k = await kindServer({ name: calendarPlugin.name, root: ROOT, server: calendarServer }, CalendarHubKind, context);
	});
	afterEach(() => k.close());

	it("supports event CRUD, ICS import deduplication, export, and Viewer read-only enforcement", async () => {
		const editor = await k.person("Editor");
		const viewer = await k.person("Viewer");
		const hub = await k.thingIn(k.pi);
		await k.role(k.pi, hub, { kind: "person", person: editor.person }, "editor");
		await k.role(k.pi, hub, { kind: "person", person: viewer.person }, "viewer");

		await k.holding(editor, k.pi, hub, async (ref, ctx) => {
			const added = (await ref.addEvent!(
				{
					title: "Architecture review",
					start: "2026-12-24T14:00:00.000Z",
					end: "2026-12-24T15:00:00.000Z",
					location: "Meet",
				},
				ctx,
			)) as CalendarActionResult<{ event: CalendarEvent }>;
			assert.equal(added.ok, true);
			const evId = added.data!.event.id;

			await until(
				ref.data!,
				(raw) => ((raw as CalendarData).events ?? []).length === 1,
				within("event added", ctx),
			);

			const updated = (await ref.updateEvent!(
				{ id: evId, title: "Architecture review (updated)", clearLocation: true },
				ctx,
			)) as CalendarActionResult<{ event: CalendarEvent }>;
			assert.equal(updated.ok, true);
			assert.equal(updated.data?.event.title, "Architecture review (updated)");
			assert.equal(updated.data?.event.location, undefined);

			// Import ICS twice -> second import updates instead of duplicating
			const icsPayload = [
				"BEGIN:VCALENDAR",
				"VERSION:2.0",
				"BEGIN:VEVENT",
				"UID:dedup-1@test",
				"DTSTART;VALUE=DATE:20261228",
				"DTEND;VALUE=DATE:20261229",
				"SUMMARY:Imported Holiday",
				"END:VEVENT",
				"END:VCALENDAR",
			].join("\r\n");

			const imp1 = (await ref.importIcs!({ icsText: icsPayload }, ctx)) as CalendarActionResult<{
				imported: number;
				updated: number;
			}>;
			assert.equal(imp1.ok, true);
			assert.equal(imp1.data?.imported, 1);

			const imp2 = (await ref.importIcs!({ icsText: icsPayload }, ctx)) as CalendarActionResult<{
				imported: number;
				updated: number;
			}>;
			assert.equal(imp2.ok, true);
			assert.equal(imp2.data?.imported, 0);
			assert.equal(imp2.data?.updated, 1);

			// Cannot delete the last local calendar
			const delLast = (await ref.removeSource!({ id: "personal" }, ctx)) as CalendarActionResult<{
				removed: boolean;
			}>;
			assert.equal(delLast.ok, false);

			// Remove event
			const removed = (await ref.removeEvent!({ id: evId }, ctx)) as CalendarActionResult<{ removed: boolean }>;
			assert.equal(removed.ok, true);
		});

		await k.holding(viewer, k.pi, hub, async (ref, ctx) => {
			assert.equal(ref.addEvent, undefined);
			assert.equal(ref.updateEvent, undefined);
			assert.equal(ref.removeEvent, undefined);
			const exported = (await ref.exportIcs!({}, ctx)) as CalendarActionResult<{ icsText: string; count: number }>;
			assert.equal(exported.ok, true);
			assert.equal(exported.data?.count, 1);
			assert.match(exported.data?.icsText ?? "", /Imported Holiday/);
		});
	});
});
