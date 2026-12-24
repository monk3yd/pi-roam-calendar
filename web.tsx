// Web facet for monk3yd.calendar: registers the CalendarHub view and the "Calendar" button in the Coding sidebar.
import { Button } from "@earendil-works/elanor-react";
import { defineFacet, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { thingPage, useLinks, useMessages, useThings } from "@earendil-works/pi-roam/v1/web";
import { CodingRailRows, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import type { SVGProps } from "react";
import styles from "./calendar.module.css";
import { CalendarScreen } from "./calendar-view.tsx";
import { CalendarHubKind, CalendarHubView } from "./contract.ts";
import { messages } from "./messages.ts";
import { calendarPlugin } from "./plugin.ts";

const HUB_QUERY = { kind: CalendarHubKind } as const;

export function CalendarIcon({ size = 18, ...props }: SVGProps<SVGSVGElement> & { readonly size?: number }) {
	return (
		<svg
			aria-hidden="true"
			fill="currentColor"
			focusable="false"
			height={props.height ?? size}
			viewBox="0 -960 960 960"
			width={props.width ?? size}
			xmlns="http://www.w3.org/2000/svg"
			{...props}
		>
			<path d="M200-80q-33 0-56.5-23.5T120-160v-560q0-33 23.5-56.5T200-800h40v-80h80v80h320v-80h80v80h40q33 0 56.5 23.5T840-720v560q0 33-23.5 56.5T760-80H200Zm0-80h560v-400H200v400Zm0-480h560v-80H200v80Zm0 0v-80 80Zm280 240q-17 0-28.5-11.5T440-440q0-17 11.5-28.5T480-480q17 0 28.5 11.5T520-440q0 17-11.5 28.5T480-400Zm-160 0q-17 0-28.5-11.5T280-440q0-17 11.5-28.5T320-480q17 0 28.5 11.5T360-440q0 17-11.5 28.5T320-400Zm320 0q-17 0-28.5-11.5T600-440q0-17 11.5-28.5T640-480q17 0 28.5 11.5T680-440q0 17-11.5 28.5T640-400ZM480-240q-17 0-28.5-11.5T440-280q0-17 11.5-28.5T480-320q17 0 28.5 11.5T520-280q0 17-11.5 28.5T480-240Zm-160 0q-17 0-28.5-11.5T280-280q0-17 11.5-28.5T320-320q17 0 28.5 11.5T360-280q0 17-11.5 28.5T320-240Zm320 0q-17 0-28.5-11.5T600-280q0-17 11.5-28.5T640-320q17 0 28.5 11.5T680-280q0 17-11.5 28.5T640-240Z" />
		</svg>
	);
}

export default defineFacet((_host, self) => {
	thingPage(self, CalendarHubKind, {
		title: messages.message("kindTitle"),
		icon: CalendarIcon,
		views: [
			{
				id: CalendarHubView,
				title: messages.message("view"),
				area: "main",
				component: CalendarScreen,
				read: ["data"],
			},
		],
	});

	// Placed in the Coding rail header at order 5: below Search (2), Routines (3), and Feed (4).
	self.contribute(CodingRailSections, [
		{
			slot: "header",
			part: calendarPlugin.id("rail-button"),
			order: 5,
			component: CalendarRailButton,
		},
	]);

	// Hide the seeded CalendarHub thing row from the root list so "Calendar" is not duplicated.
	self.contribute(CodingRailRows, [
		{
			kind: CalendarHubKind.name,
			icon: () => <span data-calendar-dup-row="" />,
		},
	]);

	self.contribute(Translations, messages.translations);
});

function CalendarRailButton({ root }: { readonly root: WorkspaceId }) {
	const hubs = useThings(root, HUB_QUERY);
	const links = useLinks();
	const { t } = useMessages(messages);
	const hub = hubs.kind === "ready" ? hubs.rows[0] : undefined;

	return (
		<Button
			className={styles.railBtn}
			data-calendar-rail-button=""
			disabled={hub === undefined}
			hierarchy="tertiary"
			iconStart={<CalendarIcon />}
			onClick={() => {
				if (hub === undefined) return;
				links.open({ kind: "thing", workspace: root, thing: hub.thing }, { kind: "app", app: CodingApp });
			}}
		>
			<span className={styles.railLabel}>{t("railButton")}</span>
		</Button>
	);
}
