/**
 * A tab clicked in the sidebar is drawn selected in the next frame, before the shell has selected it and
 * sent the state that says so: a round trip that otherwise costs two or three frames at 120 Hz. Pure, so
 * it is tested without the UI.
 */
import type { BrowserState, TabId } from "@bark/protocol"

/** The tab clicked ahead of the shell, and the one the shell had selected before the click. */
export interface Selecting {
	readonly id: TabId
	readonly from: TabId | null
}

/** How long the UI draws a clicked tab selected without the shell saying so, at most. */
export const SELECTING_MS = 300

/**
 * Whether a click on the tab can draw it selected ahead of the shell: a tab of the profile on screen,
 * other than the one already selected. A split's tabs wait for the shell, which lays out its panes, so the
 * dividers never show for panes that are not there yet.
 */
export const selectsAhead = (browser: BrowserState, id: TabId): boolean => {
	const active = browser.activeTabId
	return (
		id !== active &&
		browser.tabs.some((tab) => tab.id === id) &&
		!browser.splits.some(
			(split) => split.tabs.includes(id) || (active !== null && split.tabs.includes(active)),
		)
	)
}

/** The state with `id` as the profile on screen's selected tab: the address bar's and the sidebar's. */
export const withActive = (state: BrowserState, id: TabId | null): BrowserState => ({
	...state,
	activeTabId: id,
	profiles: state.profiles.map((profile) =>
		profile.id === state.activeProfileId ? { ...profile, activeTabId: id } : profile,
	),
})

/**
 * Whether the click is still ahead of `state`: while the shell still has the tab selected that it had
 * before the click, the state was sent before it got to the click. Once the shell has selected anything
 * else, the clicked tab or one it moved on to, its state is drawn as it is.
 */
export const stillSelecting = (selecting: Selecting | null, state: BrowserState): Selecting | null =>
	selecting === null ||
	state.activeTabId !== selecting.from ||
	!state.tabs.some((tab) => tab.id === selecting.id)
		? null
		: selecting
