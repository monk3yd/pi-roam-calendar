import { type ThingViewProps, useAction, useWatch } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo, useRef, useState } from "react";
import styles from "./calendar.module.css";
import type {
	CalendarActionResult,
	CalendarData,
	CalendarEvent,
	CalendarHubKind,
	CalendarOccurrence,
	CalendarSource,
	CalendarViewMode,
	RecurrenceFreq,
	RecurrenceRule,
} from "./contract.ts";
import {
	addDaysUtc,
	CALENDAR_COLORS,
	defaultCalendarData,
	expandEventsInRange,
	formatDateOnlyLocal,
	formatDateOnlyUtc,
	parseDateOnlyUtc,
} from "./model.ts";

const WEEKDAY_NAMES_SUN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_NAMES_MON = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const HOUR_HEIGHT_PX = 52;

interface EventDraft {
	id?: string;
	readOnly: boolean;
	sourceId: string;
	title: string;
	allDay: boolean;
	startDate: string; // YYYY-MM-DD
	startTime: string; // HH:MM
	endDate: string; // YYYY-MM-DD (inclusive in UI for all-day!)
	endTime: string; // HH:MM
	location: string;
	description: string;
	color: string;
	recurrenceFreq: "" | RecurrenceFreq;
	recurrenceInterval: number;
	recurrenceUntil: string;
}

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

function toLocalTimeInput(iso: string): string {
	const d = new Date(iso);
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatTimeShort(iso: string): string {
	const d = new Date(iso);
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function localDateTimeToUtcIso(dateStr: string, timeStr: string): string {
	const [y, m, d] = dateStr.split("-").map(Number);
	const [hh, mm] = timeStr.split(":").map(Number);
	const dt = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1, hh ?? 9, mm ?? 0, 0, 0);
	return dt.toISOString();
}

function startOfWeekLocal(anchor: Date, weekStartsOn: 0 | 1): Date {
	const d = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
	const diff = (d.getDay() - weekStartsOn + 7) % 7;
	d.setDate(d.getDate() - diff);
	return d;
}

function buildMonthGrid(anchor: Date, weekStartsOn: 0 | 1): Date[] {
	const firstOfMonth = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
	const gridStart = startOfWeekLocal(firstOfMonth, weekStartsOn);
	const cells: Date[] = [];
	for (let i = 0; i < 42; i++) {
		const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
		cells.push(d);
	}
	return cells;
}

function buildWeekDays(anchor: Date, weekStartsOn: 0 | 1): Date[] {
	const start = startOfWeekLocal(anchor, weekStartsOn);
	return Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
}

function occurrenceOverlapsLocalDay(occ: CalendarOccurrence, day: Date): boolean {
	const ymd = formatDateOnlyLocal(day);
	if (occ.allDay) {
		return occ.start <= ymd && ymd < occ.end;
	}
	const dayStartMs = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, 0, 0, 0).getTime();
	const dayEndMs = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, 0, 0, 0, 0).getTime();
	const s = Date.parse(occ.start);
	const e = Date.parse(occ.end);
	return e > dayStartMs && s < dayEndMs;
}

function formatPeriodHeading(anchor: Date, view: CalendarViewMode, weekStartsOn: 0 | 1): string {
	if (view === "month") {
		return anchor.toLocaleDateString(undefined, { month: "long", year: "numeric" });
	}
	if (view === "week") {
		const days = buildWeekDays(anchor, weekStartsOn);
		const first = days[0]!;
		const last = days[6]!;
		const sameMonth = first.getMonth() === last.getMonth();
		const firstStr = first.toLocaleDateString(undefined, { month: "short", day: "numeric" });
		const lastStr = last.toLocaleDateString(undefined, {
			month: sameMonth ? undefined : "short",
			day: "numeric",
			year: "numeric",
		});
		return `${firstStr} – ${lastStr}`;
	}
	return `Agenda from ${anchor.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
}

function makeNewDraft(
	sources: readonly CalendarSource[],
	dateStr: string,
	hour?: number,
	defaultDurationMinutes = 60,
): EventDraft {
	const defaultSource = sources.find((s) => s.kind === "local" && s.enabled) ?? sources.find((s) => s.kind === "local");
	const startHour = hour ?? 9;
	const endTotalMins = startHour * 60 + defaultDurationMinutes;
	const endHour = Math.min(23, Math.floor(endTotalMins / 60));
	const endMin = endTotalMins % 60;
	return {
		readOnly: false,
		sourceId: defaultSource?.id ?? "personal",
		title: "",
		allDay: hour === undefined,
		startDate: dateStr,
		startTime: `${pad2(startHour)}:00`,
		endDate: dateStr,
		endTime: `${pad2(endHour)}:${pad2(endMin)}`,
		location: "",
		description: "",
		color: "",
		recurrenceFreq: "",
		recurrenceInterval: 1,
		recurrenceUntil: "",
	};
}

function eventToDraft(ev: CalendarEvent, readOnly: boolean): EventDraft {
	if (ev.allDay) {
		const endDt = parseDateOnlyUtc(ev.end);
		const inclusiveEnd = endDt ? formatDateOnlyUtc(addDaysUtc(endDt, -1)) : ev.start;
		return {
			id: ev.id,
			readOnly,
			sourceId: ev.sourceId,
			title: ev.title,
			allDay: true,
			startDate: ev.start,
			startTime: "09:00",
			endDate: inclusiveEnd < ev.start ? ev.start : inclusiveEnd,
			endTime: "10:00",
			location: ev.location ?? "",
			description: ev.description ?? "",
			color: ev.color ?? "",
			recurrenceFreq: ev.recurrence?.freq ?? "",
			recurrenceInterval: ev.recurrence?.interval ?? 1,
			recurrenceUntil: ev.recurrence?.until?.slice(0, 10) ?? "",
		};
	}
	return {
		id: ev.id,
		readOnly,
		sourceId: ev.sourceId,
		title: ev.title,
		allDay: false,
		startDate: formatDateOnlyLocal(new Date(ev.start)),
		startTime: toLocalTimeInput(ev.start),
		endDate: formatDateOnlyLocal(new Date(ev.end)),
		endTime: toLocalTimeInput(ev.end),
		location: ev.location ?? "",
		description: ev.description ?? "",
		color: ev.color ?? "",
		recurrenceFreq: ev.recurrence?.freq ?? "",
		recurrenceInterval: ev.recurrence?.interval ?? 1,
		recurrenceUntil: ev.recurrence?.until?.slice(0, 10) ?? "",
	};
}

const HUB_READ = ["data"] as const;

export function CalendarScreen({ held }: ThingViewProps<typeof CalendarHubKind, typeof HUB_READ>) {
	const read = held.can.read;
	const edit = held.can.edit;
	const raw = useWatch(read?.data) as CalendarData | undefined;
	const data = raw ?? defaultCalendarData();
	const canEdit = edit !== undefined;

	const [view, setView] = useState<CalendarViewMode>(data.settings.defaultView ?? "month");
	const [anchor, setAnchor] = useState<Date>(() => new Date());
	const [showSidebar, setShowSidebar] = useState(true);
	const [searchQuery, setSearchQuery] = useState("");
	const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

	// Modals
	const [eventDraft, setEventDraft] = useState<EventDraft | null>(null);
	const [showSourceModal, setShowSourceModal] = useState<"local" | "ics_url" | null>(null);
	const [showIcsModal, setShowIcsModal] = useState(false);

	// Source modal fields
	const [newSrcName, setNewSrcName] = useState("");
	const [newSrcUrl, setNewSrcUrl] = useState("");
	const [newSrcColor, setNewSrcColor] = useState<string>(CALENDAR_COLORS[1]);
	const [newSrcRefresh, setNewSrcRefresh] = useState(30);

	// ICS modal fields
	const [icsText, setIcsText] = useState("");
	const [icsTargetSource, setIcsTargetSource] = useState(data.sources.find((s) => s.kind === "local")?.id ?? "personal");

	const weekScrollRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		if (view === "week" && weekScrollRef.current) {
			weekScrollRef.current.scrollTop = 7 * HOUR_HEIGHT_PX;
		}
	}, [view]);

	const { run, pending } = useAction(held);

	const runAction = (fn: (ctx: Parameters<NonNullable<typeof edit>["addEvent"]>[1]) => Promise<CalendarActionResult<unknown>>) => {
		void run(async (ctx) => {
			const res = await fn(ctx);
			setNotice({ text: res.message, error: !res.ok });
		});
	};

	const todayYmd = formatDateOnlyLocal(new Date());
	const weekStartsOn = data.settings.weekStartsOn ?? 1;

	const monthCells = useMemo(() => buildMonthGrid(anchor, weekStartsOn), [anchor, weekStartsOn]);
	const weekDays = useMemo(() => buildWeekDays(anchor, weekStartsOn), [anchor, weekStartsOn]);

	// Compute query window for active view
	const { windowStart, windowEnd } = useMemo(() => {
		if (view === "month") {
			const first = monthCells[0]!;
			const last = monthCells[monthCells.length - 1]!;
			const endNext = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 2);
			return {
				windowStart: formatDateOnlyLocal(new Date(first.getFullYear(), first.getMonth(), first.getDate() - 1)),
				windowEnd: formatDateOnlyLocal(endNext),
			};
		}
		if (view === "week") {
			const first = weekDays[0]!;
			const last = weekDays[6]!;
			return {
				windowStart: formatDateOnlyLocal(new Date(first.getFullYear(), first.getMonth(), first.getDate() - 1)),
				windowEnd: formatDateOnlyLocal(new Date(last.getFullYear(), last.getMonth(), last.getDate() + 2)),
			};
		}
		// Agenda: 60 days from anchor
		const start = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
		const end = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + 60);
		return {
			windowStart: formatDateOnlyLocal(start),
			windowEnd: formatDateOnlyLocal(end),
		};
	}, [view, monthCells, weekDays, anchor]);

	const occurrences = useMemo(
		() =>
			expandEventsInRange(data, {
				start: windowStart,
				end: windowEnd,
				query: view === "agenda" ? searchQuery : undefined,
			}),
		[data, windowStart, windowEnd, view, searchQuery],
	);

	const navigate = (delta: -1 | 1) => {
		setAnchor((prev) => {
			if (view === "month") return new Date(prev.getFullYear(), prev.getMonth() + delta, 1);
			if (view === "week") return new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + delta * 7);
			return new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + delta * 14);
		});
	};

	const openOccurrence = (occ: CalendarOccurrence) => {
		const ev = data.events.find((e) => e.id === occ.eventId);
		if (!ev) return;
		setEventDraft(eventToDraft(ev, occ.readOnly || !canEdit));
	};

	const handleSaveEvent = () => {
		if (!eventDraft || eventDraft.readOnly) return;
		if (!eventDraft.title.trim()) {
			setNotice({ text: "Please enter an event title.", error: true });
			return;
		}
		let start: string;
		let end: string;
		if (eventDraft.allDay) {
			start = eventDraft.startDate;
			const inclusiveEnd = parseDateOnlyUtc(eventDraft.endDate) ?? parseDateOnlyUtc(eventDraft.startDate);
			end = inclusiveEnd ? formatDateOnlyUtc(addDaysUtc(inclusiveEnd, 1)) : eventDraft.startDate;
		} else {
			start = localDateTimeToUtcIso(eventDraft.startDate, eventDraft.startTime);
			end = localDateTimeToUtcIso(eventDraft.endDate, eventDraft.endTime);
		}
		const recurrence: RecurrenceRule | undefined = eventDraft.recurrenceFreq
			? {
					freq: eventDraft.recurrenceFreq,
					interval: Math.max(1, Number(eventDraft.recurrenceInterval) || 1),
					until: eventDraft.recurrenceUntil.trim() || undefined,
				}
			: undefined;

		if (eventDraft.id && edit) {
			const payload = {
				id: eventDraft.id,
				sourceId: eventDraft.sourceId,
				title: eventDraft.title.trim(),
				allDay: eventDraft.allDay,
				start,
				end,
				location: eventDraft.location.trim(),
				clearLocation: !eventDraft.location.trim(),
				description: eventDraft.description.trim(),
				clearDescription: !eventDraft.description.trim(),
				color: eventDraft.color || undefined,
				clearColor: !eventDraft.color,
				recurrence,
				clearRecurrence: !recurrence,
			};
			runAction(async (ctx) => {
				const res = (await edit.updateEvent(payload, ctx)) as CalendarActionResult<unknown>;
				if (res.ok) setEventDraft(null);
				return res;
			});
		} else if (edit) {
			const payload = {
				sourceId: eventDraft.sourceId,
				title: eventDraft.title.trim(),
				allDay: eventDraft.allDay,
				start,
				end,
				location: eventDraft.location.trim() || undefined,
				description: eventDraft.description.trim() || undefined,
				color: eventDraft.color || undefined,
				recurrence,
			};
			runAction(async (ctx) => {
				const res = (await edit.addEvent(payload, ctx)) as CalendarActionResult<unknown>;
				if (res.ok) setEventDraft(null);
				return res;
			});
		}
	};

	const handleDeleteEvent = () => {
		if (!eventDraft?.id || !edit) return;
		const id = eventDraft.id;
		runAction(async (ctx) => {
			const res = (await edit.removeEvent({ id }, ctx)) as CalendarActionResult<unknown>;
			if (res.ok) setEventDraft(null);
			return res;
		});
	};

	const handleToggleSource = (src: CalendarSource) => {
		if (!edit) return;
		runAction(
			async (ctx) => (await edit.updateSource({ id: src.id, enabled: !src.enabled }, ctx)) as CalendarActionResult<unknown>,
		);
	};

	const handleDeleteSource = (src: CalendarSource) => {
		if (!edit) return;
		runAction(async (ctx) => (await edit.removeSource({ id: src.id }, ctx)) as CalendarActionResult<unknown>);
	};

	const handleAddSource = () => {
		if (!showSourceModal || !edit) return;
		const kind = showSourceModal;
		runAction(async (ctx) => {
			const res = (await edit.addSource(
				{
					name: newSrcName.trim(),
					kind,
					color: newSrcColor,
					url: kind === "ics_url" ? newSrcUrl.trim() : undefined,
					refreshMinutes: kind === "ics_url" ? newSrcRefresh : undefined,
				},
				ctx,
			)) as CalendarActionResult<unknown>;
			if (res.ok) {
				setShowSourceModal(null);
				setNewSrcName("");
				setNewSrcUrl("");
			}
			return res;
		});
	};

	const handleSync = (sourceId?: string) => {
		if (!edit) return;
		runAction(async (ctx) => (await edit.syncSources({ sourceId }, ctx)) as CalendarActionResult<unknown>);
	};

	const handleImportIcs = () => {
		if (!edit) return;
		runAction(async (ctx) => {
			const res = (await edit.importIcs({ icsText, sourceId: icsTargetSource }, ctx)) as CalendarActionResult<unknown>;
			if (res.ok) {
				setIcsText("");
				setShowIcsModal(false);
			}
			return res;
		});
	};

	const handleExportIcs = (sourceId?: string) => {
		if (!read) return;
		runAction(async (ctx) => {
			const res = (await read.exportIcs({ sourceId }, ctx)) as CalendarActionResult<{
				icsText: string;
				count: number;
			}>;
			if (res.ok && res.data?.icsText) {
				const blob = new Blob([res.data.icsText], { type: "text/calendar;charset=utf-8" });
				const url = URL.createObjectURL(blob);
				const a = document.createElement("a");
				a.href = url;
				a.download = sourceId ? `calendar-${sourceId}.ics` : "pi-calendar.ics";
				a.click();
				URL.revokeObjectURL(url);
			}
			return res;
		});
	};

	const localSources = data.sources.filter((s) => s.kind === "local");
	const externalSources = data.sources.filter((s) => s.kind !== "local");

	return (
		<div className={styles.screen} data-calendar-screen="">
			<header className={styles.header}>
				<div className={styles.headerLeft}>
					<button
						className={styles.btn}
						onClick={() => setShowSidebar((v) => !v)}
						title="Toggle calendars sidebar"
						type="button"
					>
						{showSidebar ? "Hide panel" : "Calendars"}
					</button>
					<h1 className={styles.title}>Calendar</h1>
				</div>

				<div className={styles.headerCenter}>
					<button className={styles.btn} onClick={() => setAnchor(new Date())} type="button">
						Today
					</button>
					<button className={styles.btn} onClick={() => navigate(-1)} title="Previous period" type="button">
						‹
					</button>
					<span className={styles.periodLabel}>{formatPeriodHeading(anchor, view, weekStartsOn)}</span>
					<button className={styles.btn} onClick={() => navigate(1)} title="Next period" type="button">
						›
					</button>
				</div>

				<div className={styles.headerRight}>
					<div className={styles.segmented} role="tablist">
						{(["month", "week", "agenda"] as const).map((mode) => (
							<button
								aria-selected={view === mode}
								className={`${styles.segmentedBtn} ${view === mode ? styles.segmentedBtnActive : ""}`}
								key={mode}
								onClick={() => setView(mode)}
								role="tab"
								type="button"
							>
								{mode[0]!.toUpperCase() + mode.slice(1)}
							</button>
						))}
					</div>

					<button
						className={styles.btn}
						onClick={() => setShowIcsModal(true)}
						title="Import or export .ics"
						type="button"
					>
						.ics
					</button>

					{canEdit && externalSources.length > 0 && (
						<button
							className={styles.btn}
							disabled={pending}
							onClick={() => handleSync()}
							title="Sync external .ics subscriptions"
							type="button"
						>
							Sync
						</button>
					)}

					{canEdit && (
						<button
							className={`${styles.btn} ${styles.btnPrimary}`}
							onClick={() =>
								setEventDraft(
									makeNewDraft(data.sources, formatDateOnlyLocal(anchor), 9, data.settings.defaultDurationMinutes),
								)
							}
							type="button"
						>
							+ New Event
						</button>
					)}
				</div>
			</header>

			{notice && (
				<div className={`${styles.banner} ${notice.error ? styles.bannerError : ""}`}>
					<span>{notice.text}</span>
					<button className={styles.iconBtn} onClick={() => setNotice(null)} type="button">
						✕
					</button>
				</div>
			)}

			<div className={styles.body}>
				{showSidebar && (
					<aside className={styles.sidebar}>
						<div className={styles.sidebarSection}>
							<div className={styles.sidebarHeading}>
								<span>Local Calendars</span>
								{canEdit && (
									<button
										className={styles.iconBtn}
										onClick={() => {
											setNewSrcColor(CALENDAR_COLORS[data.sources.length % CALENDAR_COLORS.length]!);
											setShowSourceModal("local");
										}}
										title="Add local calendar"
										type="button"
									>
										+ Add
									</button>
								)}
							</div>
							{localSources.map((src) => (
								<div className={styles.sourceRow} key={src.id}>
									<label className={styles.sourceToggle}>
										<input
											checked={src.enabled}
											disabled={!canEdit}
											onChange={() => handleToggleSource(src)}
											type="checkbox"
										/>
										<span className={styles.sourceDot} style={{ background: src.color }} />
										<span className={styles.sourceName}>{src.name}</span>
									</label>
									{canEdit && localSources.length > 1 && (
										<button
											className={styles.iconBtn}
											onClick={() => handleDeleteSource(src)}
											title="Remove calendar"
											type="button"
										>
											✕
										</button>
									)}
								</div>
							))}
						</div>

						<div className={styles.sidebarSection}>
							<div className={styles.sidebarHeading}>
								<span>Subscriptions (.ics)</span>
								{canEdit && (
									<button
										className={styles.iconBtn}
										onClick={() => {
											setNewSrcColor(CALENDAR_COLORS[data.sources.length % CALENDAR_COLORS.length]!);
											setShowSourceModal("ics_url");
										}}
										title="Subscribe to .ics URL"
										type="button"
									>
										+ Subscribe
									</button>
								)}
							</div>
							{externalSources.length === 0 ? (
								<span className={styles.sourceMeta}>No external feeds yet. Subscribe to any .ics or webcal:// URL.</span>
							) : (
								externalSources.map((src) => (
									<div key={src.id}>
										<div className={styles.sourceRow}>
											<label className={styles.sourceToggle}>
												<input
													checked={src.enabled}
													disabled={!canEdit}
													onChange={() => handleToggleSource(src)}
													type="checkbox"
												/>
												<span className={styles.sourceDot} style={{ background: src.color }} />
												<span className={styles.sourceName}>{src.name}</span>
											</label>
											{canEdit && (
												<>
													<button
														className={styles.iconBtn}
														onClick={() => handleSync(src.id)}
														title="Sync now"
														type="button"
													>
														↻
													</button>
													<button
														className={styles.iconBtn}
														onClick={() => handleDeleteSource(src)}
														title="Unsubscribe"
														type="button"
													>
														✕
													</button>
												</>
											)}
										</div>
										{src.lastError && <div className={styles.sourceError}>{src.lastError}</div>}
									</div>
								))
							)}
						</div>

						<div className={styles.sidebarSection}>
							<div className={styles.sidebarHeading}>
								<span>Connectors</span>
							</div>
							{data.connectors.map((conn) => (
								<div className={styles.connectorCard} key={conn.kind}>
									<div className={styles.connectorHeader}>
										<span>{conn.label}</span>
										<span className={`${styles.badge} ${conn.available ? styles.badgeReady : ""}`}>
											{conn.available ? "Active" : "Planned"}
										</span>
									</div>
									<span className={styles.sourceMeta}>{conn.description}</span>
								</div>
							))}
						</div>
					</aside>
				)}

				<main className={styles.main}>
					{view === "month" && (
						<MonthView
							anchor={anchor}
							canEdit={canEdit}
							cells={monthCells}
							occurrences={occurrences}
							onCreateOnDay={(dateStr) =>
								setEventDraft(makeNewDraft(data.sources, dateStr, undefined, data.settings.defaultDurationMinutes))
							}
							onSelectOccurrence={openOccurrence}
							todayYmd={todayYmd}
							weekStartsOn={weekStartsOn}
						/>
					)}

					{view === "week" && (
						<WeekView
							canEdit={canEdit}
							days={weekDays}
							occurrences={occurrences}
							onCreateAtSlot={(dateStr, hour) =>
								setEventDraft(makeNewDraft(data.sources, dateStr, hour, data.settings.defaultDurationMinutes))
							}
							onSelectOccurrence={openOccurrence}
							scrollRef={weekScrollRef}
							todayYmd={todayYmd}
						/>
					)}

					{view === "agenda" && (
						<AgendaView
							occurrences={occurrences}
							onSearchChange={setSearchQuery}
							onSelectOccurrence={openOccurrence}
							searchQuery={searchQuery}
						/>
					)}
				</main>
			</div>

			{/* Event Modal */}
			{eventDraft && (
				<div className={styles.modalOverlay} onClick={() => setEventDraft(null)} role="presentation">
					<div className={styles.modal} onClick={(e) => e.stopPropagation()} role="dialog">
						<div className={styles.modalHeader}>
							<h2 className={styles.modalTitle}>
								{eventDraft.readOnly ? "Event Details (Read-Only)" : eventDraft.id ? "Edit Event" : "New Event"}
							</h2>
							<button className={styles.iconBtn} onClick={() => setEventDraft(null)} type="button">
								✕
							</button>
						</div>

						<div className={styles.formGrid}>
							<div className={styles.field}>
								<label className={styles.label} htmlFor="cal-ev-title">
									Title
								</label>
								<input
									className={styles.input}
									disabled={eventDraft.readOnly}
									id="cal-ev-title"
									onChange={(e) => setEventDraft({ ...eventDraft, title: e.target.value })}
									placeholder="Team sync, dentist, focus block..."
									type="text"
									value={eventDraft.title}
								/>
							</div>

							<div className={styles.formRow}>
								<div className={styles.field}>
									<label className={styles.label} htmlFor="cal-ev-source">
										Calendar
									</label>
									<select
										className={styles.select}
										disabled={eventDraft.readOnly}
										id="cal-ev-source"
										onChange={(e) => setEventDraft({ ...eventDraft, sourceId: e.target.value })}
										value={eventDraft.sourceId}
									>
										{(eventDraft.readOnly ? data.sources : localSources).map((s) => (
											<option key={s.id} value={s.id}>
												{s.name}
											</option>
										))}
									</select>
								</div>

								<div className={styles.field} style={{ justifyContent: "flex-end" }}>
									<label className={styles.checkboxLabel}>
										<input
											checked={eventDraft.allDay}
											disabled={eventDraft.readOnly}
											onChange={(e) => setEventDraft({ ...eventDraft, allDay: e.target.checked })}
											type="checkbox"
										/>
										All-day event
									</label>
								</div>
							</div>

							<div className={styles.formRow}>
								<div className={styles.field}>
									<label className={styles.label} htmlFor="cal-ev-start-date">
										Start date
									</label>
									<input
										className={styles.input}
										disabled={eventDraft.readOnly}
										id="cal-ev-start-date"
										onChange={(e) => {
											const nextStart = e.target.value;
											setEventDraft({
												...eventDraft,
												startDate: nextStart,
												endDate: eventDraft.endDate < nextStart ? nextStart : eventDraft.endDate,
											});
										}}
										type="date"
										value={eventDraft.startDate}
									/>
								</div>
								{!eventDraft.allDay && (
									<div className={styles.field}>
										<label className={styles.label} htmlFor="cal-ev-start-time">
											Start time
										</label>
										<input
											className={styles.input}
											disabled={eventDraft.readOnly}
											id="cal-ev-start-time"
											onChange={(e) => setEventDraft({ ...eventDraft, startTime: e.target.value })}
											type="time"
											value={eventDraft.startTime}
										/>
									</div>
								)}
							</div>

							<div className={styles.formRow}>
								<div className={styles.field}>
									<label className={styles.label} htmlFor="cal-ev-end-date">
										End date
									</label>
									<input
										className={styles.input}
										disabled={eventDraft.readOnly}
										id="cal-ev-end-date"
										onChange={(e) => setEventDraft({ ...eventDraft, endDate: e.target.value })}
										type="date"
										value={eventDraft.endDate}
									/>
								</div>
								{!eventDraft.allDay && (
									<div className={styles.field}>
										<label className={styles.label} htmlFor="cal-ev-end-time">
											End time
										</label>
										<input
											className={styles.input}
											disabled={eventDraft.readOnly}
											id="cal-ev-end-time"
											onChange={(e) => setEventDraft({ ...eventDraft, endTime: e.target.value })}
											type="time"
											value={eventDraft.endTime}
										/>
									</div>
								)}
							</div>

							<div className={styles.formRow}>
								<div className={styles.field}>
									<label className={styles.label} htmlFor="cal-ev-repeat">
										Repeat
									</label>
									<select
										className={styles.select}
										disabled={eventDraft.readOnly}
										id="cal-ev-repeat"
										onChange={(e) =>
											setEventDraft({ ...eventDraft, recurrenceFreq: e.target.value as "" | RecurrenceFreq })
										}
										value={eventDraft.recurrenceFreq}
									>
										<option value="">Does not repeat</option>
										<option value="daily">Daily</option>
										<option value="weekly">Weekly</option>
										<option value="monthly">Monthly</option>
										<option value="yearly">Yearly</option>
									</select>
								</div>

								{eventDraft.recurrenceFreq && (
									<div className={styles.field}>
										<label className={styles.label} htmlFor="cal-ev-until">
											Until (optional)
										</label>
										<input
											className={styles.input}
											disabled={eventDraft.readOnly}
											id="cal-ev-until"
											onChange={(e) => setEventDraft({ ...eventDraft, recurrenceUntil: e.target.value })}
											type="date"
											value={eventDraft.recurrenceUntil}
										/>
									</div>
								)}
							</div>

							<div className={styles.field}>
								<label className={styles.label} htmlFor="cal-ev-loc">
									Location
								</label>
								<input
									className={styles.input}
									disabled={eventDraft.readOnly}
									id="cal-ev-loc"
									onChange={(e) => setEventDraft({ ...eventDraft, location: e.target.value })}
									placeholder="Zoom, Room 2, Coffee shop..."
									type="text"
									value={eventDraft.location}
								/>
							</div>

							<div className={styles.field}>
								<label className={styles.label} htmlFor="cal-ev-desc">
									Description
								</label>
								<textarea
									className={styles.textarea}
									disabled={eventDraft.readOnly}
									id="cal-ev-desc"
									onChange={(e) => setEventDraft({ ...eventDraft, description: e.target.value })}
									placeholder="Notes, agenda, links..."
									value={eventDraft.description}
								/>
							</div>

							{!eventDraft.readOnly && (
								<div className={styles.field}>
									<span className={styles.label}>Color override (optional)</span>
									<div className={styles.colorSwatches}>
										<button
											className={styles.btn}
											onClick={() => setEventDraft({ ...eventDraft, color: "" })}
											type="button"
										>
											Default
										</button>
										{CALENDAR_COLORS.map((c) => (
											<button
												aria-label={`Color ${c}`}
												className={`${styles.swatch} ${eventDraft.color === c ? styles.swatchSelected : ""}`}
												key={c}
												onClick={() => setEventDraft({ ...eventDraft, color: c })}
												style={{ background: c }}
												type="button"
											/>
										))}
									</div>
								</div>
							)}
						</div>

						<div className={styles.modalFooter}>
							{!eventDraft.readOnly && eventDraft.id && (
								<button
									className={`${styles.btn} ${styles.btnDanger}`}
									disabled={pending}
									onClick={handleDeleteEvent}
									type="button"
								>
									Delete
								</button>
							)}
							<div className={styles.modalFooterRight}>
								<button className={styles.btn} onClick={() => setEventDraft(null)} type="button">
									{eventDraft.readOnly ? "Close" : "Cancel"}
								</button>
								{!eventDraft.readOnly && (
									<button
										className={`${styles.btn} ${styles.btnPrimary}`}
										disabled={pending}
										onClick={handleSaveEvent}
										type="button"
									>
										{eventDraft.id ? "Save Changes" : "Create Event"}
									</button>
								)}
							</div>
						</div>
					</div>
				</div>
			)}

			{/* Add Local Calendar / Subscribe .ics Modal */}
			{showSourceModal && (
				<div className={styles.modalOverlay} onClick={() => setShowSourceModal(null)} role="presentation">
					<div className={styles.modal} onClick={(e) => e.stopPropagation()} role="dialog">
						<div className={styles.modalHeader}>
							<h2 className={styles.modalTitle}>
								{showSourceModal === "local" ? "New Local Calendar" : "Subscribe to .ics Feed"}
							</h2>
							<button className={styles.iconBtn} onClick={() => setShowSourceModal(null)} type="button">
								✕
							</button>
						</div>

						<div className={styles.formGrid}>
							<div className={styles.field}>
								<label className={styles.label} htmlFor="cal-src-name">
									Name
								</label>
								<input
									className={styles.input}
									id="cal-src-name"
									onChange={(e) => setNewSrcName(e.target.value)}
									placeholder={showSourceModal === "local" ? "Work, Family, Projects..." : "Holidays, Team Calendar..."}
									type="text"
									value={newSrcName}
								/>
							</div>

							{showSourceModal === "ics_url" && (
								<>
									<div className={styles.field}>
										<label className={styles.label} htmlFor="cal-src-url">
											Feed URL (.ics or webcal://)
										</label>
										<input
											className={styles.input}
											id="cal-src-url"
											onChange={(e) => setNewSrcUrl(e.target.value)}
											placeholder="https://example.com/calendar.ics"
											type="url"
											value={newSrcUrl}
										/>
									</div>
									<div className={styles.field}>
										<label className={styles.label} htmlFor="cal-src-refresh">
											Refresh interval (minutes)
										</label>
										<input
											className={styles.input}
											id="cal-src-refresh"
											max={1440}
											min={5}
											onChange={(e) => setNewSrcRefresh(Number(e.target.value) || 30)}
											type="number"
											value={newSrcRefresh}
										/>
									</div>
								</>
							)}

							<div className={styles.field}>
								<span className={styles.label}>Color</span>
								<div className={styles.colorSwatches}>
									{CALENDAR_COLORS.map((c) => (
										<button
											aria-label={`Color ${c}`}
											className={`${styles.swatch} ${newSrcColor === c ? styles.swatchSelected : ""}`}
											key={c}
											onClick={() => setNewSrcColor(c)}
											style={{ background: c }}
											type="button"
										/>
									))}
								</div>
							</div>
						</div>

						<div className={styles.modalFooter}>
							<div className={styles.modalFooterRight}>
								<button className={styles.btn} onClick={() => setShowSourceModal(null)} type="button">
									Cancel
								</button>
								<button
									className={`${styles.btn} ${styles.btnPrimary}`}
									disabled={pending || !newSrcName.trim()}
									onClick={handleAddSource}
									type="button"
								>
									{showSourceModal === "local" ? "Create" : "Subscribe & Sync"}
								</button>
							</div>
						</div>
					</div>
				</div>
			)}

			{/* Import / Export .ics Modal */}
			{showIcsModal && (
				<div className={styles.modalOverlay} onClick={() => setShowIcsModal(false)} role="presentation">
					<div className={styles.modal} onClick={(e) => e.stopPropagation()} role="dialog">
						<div className={styles.modalHeader}>
							<h2 className={styles.modalTitle}>Import / Export iCalendar (.ics)</h2>
							<button className={styles.iconBtn} onClick={() => setShowIcsModal(false)} type="button">
								✕
							</button>
						</div>

						<div className={styles.formGrid}>
							<div className={styles.field}>
								<span className={styles.label}>Export</span>
								<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
									<button
										className={styles.btn}
										disabled={pending}
										onClick={() => handleExportIcs()}
										type="button"
									>
										Download all enabled (.ics)
									</button>
									{localSources.map((s) => (
										<button
											className={styles.btn}
											disabled={pending}
											key={s.id}
											onClick={() => handleExportIcs(s.id)}
											type="button"
										>
											Export {s.name}
										</button>
									))}
								</div>
							</div>

							{canEdit && (
								<>
									<div className={styles.field}>
										<label className={styles.label} htmlFor="cal-ics-target">
											Import into local calendar
										</label>
										<select
											className={styles.select}
											id="cal-ics-target"
											onChange={(e) => setIcsTargetSource(e.target.value)}
											value={icsTargetSource}
										>
											{localSources.map((s) => (
												<option key={s.id} value={s.id}>
													{s.name}
												</option>
											))}
										</select>
									</div>

									<div className={styles.field}>
										<label className={styles.label} htmlFor="cal-ics-file">
											Upload .ics file
										</label>
										<input
											accept=".ics,text/calendar"
											id="cal-ics-file"
											onChange={(e) => {
												const file = e.target.files?.[0];
												if (!file) return;
												void file.text().then((txt) => setIcsText(txt));
											}}
											type="file"
										/>
									</div>

									<div className={styles.field}>
										<label className={styles.label} htmlFor="cal-ics-text">
											Or paste .ics content
										</label>
										<textarea
											className={styles.textarea}
											id="cal-ics-text"
											onChange={(e) => setIcsText(e.target.value)}
											placeholder="BEGIN:VCALENDAR..."
											value={icsText}
										/>
									</div>
								</>
							)}
						</div>

						<div className={styles.modalFooter}>
							<div className={styles.modalFooterRight}>
								<button className={styles.btn} onClick={() => setShowIcsModal(false)} type="button">
									Close
								</button>
								{canEdit && (
									<button
										className={`${styles.btn} ${styles.btnPrimary}`}
										disabled={pending || !icsText.trim()}
										onClick={handleImportIcs}
										type="button"
									>
										Import .ics
									</button>
								)}
							</div>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}

function MonthView({
	anchor,
	cells,
	occurrences,
	todayYmd,
	weekStartsOn,
	canEdit,
	onCreateOnDay,
	onSelectOccurrence,
}: {
	anchor: Date;
	cells: readonly Date[];
	occurrences: readonly CalendarOccurrence[];
	todayYmd: string;
	weekStartsOn: 0 | 1;
	canEdit: boolean;
	onCreateOnDay: (dateStr: string) => void;
	onSelectOccurrence: (occ: CalendarOccurrence) => void;
}) {
	const headers = weekStartsOn === 0 ? WEEKDAY_NAMES_SUN : WEEKDAY_NAMES_MON;
	const currentMonth = anchor.getMonth();

	return (
		<div className={styles.monthWrap}>
			<div className={styles.weekdayHeader}>
				{headers.map((label) => (
					<div className={styles.weekdayCell} key={label}>
						{label}
					</div>
				))}
			</div>
			<div className={styles.monthGrid}>
				{cells.map((day) => {
					const ymd = formatDateOnlyLocal(day);
					const isToday = ymd === todayYmd;
					const isOutside = day.getMonth() !== currentMonth;
					const dayEvents = occurrences.filter((occ) => occurrenceOverlapsLocalDay(occ, day));
					const visible = dayEvents.slice(0, 4);
					const overflow = dayEvents.length - visible.length;

					return (
						<div
							className={`${styles.dayCell} ${isOutside ? styles.dayCellOutside : ""}`}
							key={ymd}
							onClick={() => {
								if (canEdit) onCreateOnDay(ymd);
							}}
						>
							<div className={styles.dayCellHeader}>
								<span className={`${styles.dayNumber} ${isToday ? styles.dayNumberToday : ""}`}>
									{day.getDate()}
								</span>
							</div>
							{visible.map((occ) => (
								<button
									className={styles.eventPill}
									key={occ.occurrenceId}
									onClick={(e) => {
										e.stopPropagation();
										onSelectOccurrence(occ);
									}}
									style={{ borderLeftColor: occ.color }}
									title={`${occ.title}${occ.location ? ` — ${occ.location}` : ""}`}
									type="button"
								>
									{!occ.allDay && <span className={styles.eventPillTime}>{formatTimeShort(occ.start)}</span>}
									<span className={styles.eventPillTitle}>{occ.title}</span>
								</button>
							))}
							{overflow > 0 && <span className={styles.moreCount}>+{overflow} more</span>}
						</div>
					);
				})}
			</div>
		</div>
	);
}

function WeekView({
	days,
	occurrences,
	todayYmd,
	canEdit,
	scrollRef,
	onCreateAtSlot,
	onSelectOccurrence,
}: {
	days: readonly Date[];
	occurrences: readonly CalendarOccurrence[];
	todayYmd: string;
	canEdit: boolean;
	scrollRef: React.RefObject<HTMLDivElement | null>;
	onCreateAtSlot: (dateStr: string, hour: number) => void;
	onSelectOccurrence: (occ: CalendarOccurrence) => void;
}) {
	const now = new Date();
	const nowMinutes = now.getHours() * 60 + now.getMinutes();

	return (
		<div className={styles.weekWrap}>
			<div className={styles.weekHeaderRow}>
				<div />
				{days.map((day) => {
					const ymd = formatDateOnlyLocal(day);
					const isToday = ymd === todayYmd;
					return (
						<div className={`${styles.weekHeaderCell} ${isToday ? styles.weekHeaderToday : ""}`} key={ymd}>
							{day.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}
						</div>
					);
				})}
			</div>

			<div className={styles.weekAllDayRow}>
				<div className={styles.weekAllDayLabel}>All day</div>
				{days.map((day) => {
					const ymd = formatDateOnlyLocal(day);
					const allDayEvents = occurrences.filter((occ) => occ.allDay && occurrenceOverlapsLocalDay(occ, day));
					return (
						<div className={styles.weekAllDayCell} key={ymd}>
							{allDayEvents.map((occ) => (
								<button
									className={styles.eventPill}
									key={occ.occurrenceId}
									onClick={() => onSelectOccurrence(occ)}
									style={{ borderLeftColor: occ.color }}
									type="button"
								>
									<span className={styles.eventPillTitle}>{occ.title}</span>
								</button>
							))}
						</div>
					);
				})}
			</div>

			<div className={styles.weekScroll} ref={scrollRef}>
				<div className={styles.weekGrid}>
					<div className={styles.weekHourCol}>
						{HOURS.map((h) => (
							<div className={styles.weekHourLabel} key={h}>
								{h === 0 ? "" : `${pad2(h)}:00`}
							</div>
						))}
					</div>

					{days.map((day) => {
						const ymd = formatDateOnlyLocal(day);
						const isToday = ymd === todayYmd;
						const dayStartMs = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, 0, 0, 0).getTime();
						const dayEndMs = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, 0, 0, 0, 0).getTime();
						const timed = occurrences.filter((occ) => !occ.allDay && occurrenceOverlapsLocalDay(occ, day));

						return (
							<div className={styles.weekDayCol} key={ymd}>
								{HOURS.map((h) => (
									<div
										className={styles.weekHourSlot}
										key={h}
										onClick={() => {
											if (canEdit) onCreateAtSlot(ymd, h);
										}}
									/>
								))}

								{isToday && (
									<div className={styles.nowLine} style={{ top: `${(nowMinutes / 60) * HOUR_HEIGHT_PX}px` }} />
								)}

								{timed.map((occ) => {
									const sMs = Math.max(dayStartMs, Date.parse(occ.start));
									const eMs = Math.min(dayEndMs, Date.parse(occ.end));
									const topMins = (sMs - dayStartMs) / 60_000;
									const durMins = Math.max(20, (eMs - sMs) / 60_000);
									return (
										<button
											className={styles.weekEventBlock}
											key={occ.occurrenceId}
											onClick={(e) => {
												e.stopPropagation();
												onSelectOccurrence(occ);
											}}
											style={{
												top: `${(topMins / 60) * HOUR_HEIGHT_PX}px`,
												height: `${(durMins / 60) * HOUR_HEIGHT_PX - 2}px`,
												background: occ.color,
											}}
											title={`${occ.title} (${formatTimeShort(occ.start)} – ${formatTimeShort(occ.end)})`}
											type="button"
										>
											<div style={{ fontWeight: 600 }}>{occ.title}</div>
											<div style={{ fontSize: 10.5, opacity: 0.9 }}>
												{formatTimeShort(occ.start)} – {formatTimeShort(occ.end)}
											</div>
										</button>
									);
								})}
							</div>
						);
					})}
				</div>
			</div>
		</div>
	);
}

function AgendaView({
	occurrences,
	searchQuery,
	onSearchChange,
	onSelectOccurrence,
}: {
	occurrences: readonly CalendarOccurrence[];
	searchQuery: string;
	onSearchChange: (q: string) => void;
	onSelectOccurrence: (occ: CalendarOccurrence) => void;
}) {
	const grouped = useMemo(() => {
		const map = new Map<string, CalendarOccurrence[]>();
		for (const occ of occurrences) {
			const dayKey = occ.allDay ? occ.start : formatDateOnlyLocal(new Date(occ.start));
			const list = map.get(dayKey) ?? [];
			list.push(occ);
			map.set(dayKey, list);
		}
		return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
	}, [occurrences]);

	return (
		<div className={styles.agendaWrap}>
			<div className={styles.agendaToolbar}>
				<input
					className={styles.searchInput}
					onChange={(e) => onSearchChange(e.target.value)}
					placeholder="Search upcoming events (title, location, description)..."
					type="search"
					value={searchQuery}
				/>
			</div>

			{grouped.length === 0 ? (
				<div className={styles.empty}>
					<span>No upcoming events in this window.</span>
				</div>
			) : (
				grouped.map(([dayKey, items]) => {
					const [y, m, d] = dayKey.split("-").map(Number);
					const label = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1).toLocaleDateString(undefined, {
						weekday: "long",
						month: "long",
						day: "numeric",
						year: "numeric",
					});
					return (
						<div className={styles.agendaDayGroup} key={dayKey}>
							<div className={styles.agendaDayHeading}>{label}</div>
							{items.map((occ) => (
								<button
									className={styles.agendaCard}
									key={occ.occurrenceId}
									onClick={() => onSelectOccurrence(occ)}
									style={{ borderLeftColor: occ.color }}
									type="button"
								>
									<div className={styles.agendaTime}>
										{occ.allDay ? "All day" : `${formatTimeShort(occ.start)} – ${formatTimeShort(occ.end)}`}
									</div>
									<div className={styles.agendaContent}>
										<div className={styles.agendaTitle}>
											{occ.title} {occ.recurring ? "↻" : ""}
										</div>
										<div className={styles.agendaMeta}>
											{occ.sourceName}
											{occ.location ? ` · ${occ.location}` : ""}
											{occ.readOnly ? " · Read-only" : ""}
										</div>
										{occ.description && <div className={styles.agendaMeta}>{occ.description}</div>}
									</div>
								</button>
							))}
						</div>
					);
				})
			)}
		</div>
	);
}
