# Calendar

Unified singleton calendar hub for Pi Roam with local Chord-backed events, recurrence, `.ics` import/export & URL subscriptions, full agent tools, `@Calendar` mentions, and an extensible connector interface for future external providers (Google Calendar, Outlook / Microsoft 365, CalDAV).

## Features

- **Singleton Calendar Hub (`monk3yd.calendar.hub`)**: seeded once at Root and accessible from the Coding rail sidebar right below Search, Routines, and Feed.
- **Views**: Month, Week (with 24h timeline & current-time indicator), and searchable Agenda view.
- **Local Calendars & Events**: create multiple color-coded local calendars, timed or all-day events, recurrence rules (`daily`, `weekly`, `monthly`, `yearly` with `interval`, `until`, `count`, `byDay`), locations, descriptions, and color overrides.
- **iCalendar (`.ics`)**:
  - Subscribe to public/secret `http(s)://` or `webcal://` `.ics` feeds with automatic background refresh and manual Sync.
  - Import `.ics` files or pasted text into any local calendar (deduplicated by `UID`).
  - Export all enabled calendars or any single calendar as `.ics`.
- **Extensible Connector Architecture**: built around a `CalendarConnector` registry (`ics_url` active today; `google`, `outlook`, `caldav` typed slots ready for future OAuth/CalDAV sync).
- **Agent Tools (`monk3yd__calendar__hub`)**:
  - `read` — query expanded occurrences in `[start, end)` with optional source and text search filters.
  - `add`, `update`, `remove` — manage local calendar events.
  - `availability` — find open time blocks during working hours.
  - `sources`, `sync`, `import` — inspect sources/connectors, refresh external feeds, and import `.ics` payloads.
- **Mentions**: `@Calendar` expands upcoming events for the next 7 days into the agent's context.

## Development

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
```
