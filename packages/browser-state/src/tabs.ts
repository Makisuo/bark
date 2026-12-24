/**
 * The sidebar's order of tabs: one list, grouped by zone, Favorites first, then Pinned, then Today. These
 * are pure so the shell's bookkeeping can be tested without Electron.
 */
import { GroupColor, SplitOrientation, type TabId, TabZone } from "@bark/protocol"
import { Schema } from "effect"
import { SavedFolder } from "./pinned.ts"

export interface Placed {
	readonly id: TabId
	readonly zone: TabZone
}

const RANK = { Favorite: 0, Pinned: 1, Today: 2 } satisfies Record<TabZone, number>

/** Each order looked in more than once, by tab. A change to the sidebar makes a new order, never edits one. */
const indexes = new WeakMap<ReadonlyArray<Placed>, ReadonlyMap<TabId, Placed> | "Asked">()

/**
 * Where `id` is in `order`. Every publication asks it of every tab, so from the second question on an order is
 * answered from an index of it. The first looks through it: an order is often replaced after one.
 */
export const placeIn = (order: ReadonlyArray<Placed>, id: TabId): Placed | undefined => {
	const known = indexes.get(order)
	if (known === undefined) {
		indexes.set(order, "Asked")
		return order.find((placed) => placed.id === id)
	}
	if (known !== "Asked") return known.get(id)
	const index = new Map<TabId, Placed>()
	// The first of an id, as looking through would find.
	for (const placed of order) if (!index.has(placed.id)) index.set(placed.id, placed)
	indexes.set(order, index)
	return index.get(id)
}

/** The one tab put in `before` to make `order`, where that is all that changed. */
export const insertedIn = (
	before: ReadonlyArray<Placed>,
	order: ReadonlyArray<Placed>,
): Placed | undefined => {
	if (order.length !== before.length + 1) return undefined
	let at = 0
	while (at < before.length && order[at] === before[at]) at++
	for (let i = at; i < before.length; i++) if (order[i + 1] !== before[i]) return undefined
	return order[at]
}

/** Orders tabs as the sidebar shows them, keeping their order within each zone. */
export const sidebarOrder = <T extends Placed>(tabs: ReadonlyArray<T>): Array<T> =>
	tabs
		.map((tab, position) => ({ tab, position }))
		.toSorted((a, b) => RANK[a.tab.zone] - RANK[b.tab.zone] || a.position - b.position)
		.map(({ tab }) => tab)

/**
 * Puts a tab that is not in `order` where `moveTab` would: before the tab now at `index` in its zone, or at the
 * zone's end when `index` is past it. `order` is in the sidebar's order, as every change leaves it, so the zone
 * is one stretch of it and nothing is sorted: a launch opens every saved tab this way.
 */
export const insertTab = <T extends Placed>(order: ReadonlyArray<T>, tab: T, index: number): Array<T> => {
	const rank = RANK[tab.zone]
	let start = 0
	while (start < order.length && RANK[order[start]?.zone ?? "Today"] < rank) start++
	let end = start
	while (end < order.length && RANK[order[end]?.zone ?? "Today"] === rank) end++
	return order.toSpliced(Math.min(start + Math.max(0, index), end), 0, tab)
}

/**
 * Moves `id` into `zone`, before the tab now at `index` among that zone's other tabs, or to the zone's end
 * when `index` is past it. An unknown id leaves the order as it is.
 */
export const moveTab = <T extends Placed>(
	tabs: ReadonlyArray<T>,
	id: TabId,
	zone: TabZone,
	index: number,
	withZone: (tab: T, zone: TabZone) => T,
): Array<T> => moveTabs(tabs, [id], zone, index, withZone)

/**
 * Moves the tabs `ids`, in that order and next to each other, into `zone`: before the tab now at `index`
 * among that zone's tabs that are not moving, or to the zone's end when `index` is past it. A split moves
 * this way, as one. Unknown ids are left out.
 */
export const moveTabs = <T extends Placed>(
	tabs: ReadonlyArray<T>,
	ids: ReadonlyArray<TabId>,
	zone: TabZone,
	index: number,
	withZone: (tab: T, zone: TabZone) => T,
): Array<T> => {
	const moved = ids.flatMap((id) => {
		const tab = tabs.find((each) => each.id === id)
		return tab === undefined ? [] : [withZone(tab, zone)]
	})
	if (moved.length === 0) return sidebarOrder(tabs)
	const rest = sidebarOrder(tabs.filter((tab) => !ids.includes(tab.id)))
	const inZone = rest.filter((tab) => tab.zone === zone)
	const before = inZone[Math.max(0, index)]
	if (before !== undefined) {
		const at = rest.indexOf(before)
		return [...rest.slice(0, at), ...moved, ...rest.slice(at)]
	}
	const last = inZone.at(-1)
	if (last !== undefined) {
		const at = rest.indexOf(last) + 1
		return [...rest.slice(0, at), ...moved, ...rest.slice(at)]
	}
	const after = rest.findIndex((tab) => RANK[tab.zone] > RANK[zone])
	return after === -1 ? [...rest, ...moved] : [...rest.slice(0, after), ...moved, ...rest.slice(after)]
}

/**
 * Gathers `ids` next to each other in `zone`, in that order, where the tab `at` is now: the tabs of a split
 * the sidebar draws as one row.
 */
export const gatherTabs = <T extends Placed>(
	tabs: ReadonlyArray<T>,
	ids: ReadonlyArray<TabId>,
	zone: TabZone,
	at: TabId,
	withZone: (tab: T, zone: TabZone) => T,
): Array<T> => {
	const ordered = sidebarOrder(tabs)
	const anchor = ordered.findIndex((tab) => tab.id === at)
	const index = ordered
		.slice(0, Math.max(0, anchor))
		.filter((tab) => tab.zone === zone && !ids.includes(tab.id)).length
	return moveTabs(ordered, ids, zone, index, withZone)
}

/**
 * Takes `id` out of the order. When it was the active tab, the tab now at its place becomes active, or the
 * one before it when it was last; with no tab left, none is. Closing a tab that is not there changes
 * nothing, so a close that arrives twice (the page's own `window.close()`, then the extensions hearing of
 * it) is harmless.
 */
export const withoutTab = <T extends Placed>(
	order: ReadonlyArray<T>,
	activeTabId: TabId | null,
	id: TabId,
): { readonly order: Array<T>; readonly activeTabId: TabId | null } => {
	const index = order.findIndex((placed) => placed.id === id)
	if (index === -1) return { order: [...order], activeTabId }
	const rest = order.filter((placed) => placed.id !== id)
	if (activeTabId !== id) return { order: rest, activeTabId }
	return { order: rest, activeTabId: rest[Math.min(index, rest.length - 1)]?.id ?? null }
}

/** How many pages back, and forward, a saved tab keeps of its history; the rest are let go. */
export const MAX_SAVED_HISTORY = 50

/**
 * A tab's Back and Forward, as it is saved: its pages, oldest first, and the one it is on. Each page
 * keeps its address and title, not its form or scroll state, so the file stays small.
 */
export const SavedHistory = Schema.Struct({
	entries: Schema.Array(Schema.Struct({ url: Schema.String, title: Schema.String })),
	index: Schema.Int,
})
export type SavedHistory = typeof SavedHistory.Type

/**
 * The pages of `history` kept when it is saved: up to `MAX_SAVED_HISTORY` either side of the one it is
 * on, with `index` still pointing at it. A history with no pages, or an index outside them, is none.
 */
export const trimHistory = (history: SavedHistory): SavedHistory | undefined => {
	const { entries, index } = history
	if (index < 0 || index >= entries.length) return undefined
	const start = Math.max(0, index - MAX_SAVED_HISTORY)
	const end = Math.min(entries.length, index + MAX_SAVED_HISTORY + 1)
	return {
		entries: entries.slice(start, end).map(({ url, title }) => ({ url, title })),
		index: index - start,
	}
}

/** A group a saved Today tab is in: each of its tabs carries it, so the group comes back with them. */
const SavedGroup = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	color: GroupColor,
	collapsed: Schema.Boolean,
})

/**
 * The page a Favorite or Pinned tab is pinned to, which closing it goes back to, with the title and icon
 * it had there; `landed` is where a pin that redirects came to rest.
 */
export const SavedPin = Schema.Struct({
	url: Schema.String,
	title: Schema.String,
	favicon: Schema.NullOr(Schema.String),
	landed: Schema.optionalKey(Schema.String),
})
export type SavedPin = typeof SavedPin.Type

/**
 * A tab, saved to `sidebar.json` so it comes back on the next launch, as Arc's do. It comes back asleep,
 * so it keeps the title and icon the sidebar shows until it is visited; a file from before they were kept
 * has neither. A Favorite or Pinned tab keeps the page it is pinned to (`pin`). It keeps its Back and
 * Forward too (`history`), and wakes where it was in them. A Pinned tab in a folder names the folder
 * (`pinned.ts`); one in a split, Pinned or Today, names the split with its share of the width, and a
 * Today tab in a group names the group, so each comes back as one. A Today tab keeps when it was last on
 * screen, so a relaunch does not reset how long it has to go before the Archive. The tab a profile
 * showed is marked `active`, and is the one it shows again.
 */
export const SavedTab = Schema.Struct({
	/** What a Favorite's place in the shared grid is saved under. */
	favoriteKey: Schema.optionalKey(Schema.String),
	/** The `favoriteKey` of another profile's Favorite, on the page this profile opened it in. */
	sharedFrom: Schema.optionalKey(Schema.String),
	/** Whether that page was a Today tab first, and is one again when sharing ends. */
	returnToToday: Schema.optionalKey(Schema.Boolean),
	syncId: Schema.optionalKey(Schema.String),
	url: Schema.String,
	zone: TabZone,
	title: Schema.optionalKey(Schema.String),
	favicon: Schema.optionalKey(Schema.NullOr(Schema.String)),
	/** The name a Favorite or Pinned tab was given (Rename Tab…), shown in place of its title. */
	name: Schema.optionalKey(Schema.String),
	/**
	 * The page a Favorite or Pinned tab is pinned to. A file from before pins has none: the tab is pinned to
	 * the page it was saved on.
	 */
	pin: Schema.optionalKey(SavedPin),
	folder: Schema.optionalKey(Schema.String),
	/**
	 * The split the tab is a pane of: its id, the tab's share of the split's length, and which way the
	 * split's panes sit (absent in files saved before splits could stack, which were all side by side).
	 */
	split: Schema.optionalKey(
		Schema.Struct({
			id: Schema.String,
			size: Schema.Finite,
			orientation: Schema.optionalKey(SplitOrientation),
		}),
	),
	group: Schema.optionalKey(SavedGroup),
	history: Schema.optionalKey(SavedHistory),
	lastShown: Schema.optionalKey(Schema.Finite),
	/** When the tab was last on screen, `null` if it never was (opened in the background). */
	shownAt: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
	active: Schema.optionalKey(Schema.Boolean),
})
export type SavedTab = typeof SavedTab.Type

/**
 * A closed tab ⇧⌘T can bring back, saved to `closed-tabs.json` so the stack outlasts a relaunch: where
 * it was (its zone, and its place among that zone's tabs), its Back and Forward, and its pin.
 */
export const SavedClosedTab = Schema.Struct({
	url: Schema.String,
	zone: TabZone,
	index: Schema.Int,
	title: Schema.optionalKey(Schema.String),
	favicon: Schema.optionalKey(Schema.NullOr(Schema.String)),
	history: Schema.optionalKey(SavedHistory),
	/** A closed Favorite or Pinned tab's pin, so ⇧⌘T brings it back still pinned to its page. */
	pin: Schema.optionalKey(SavedPin),
})
export type SavedClosedTab = typeof SavedClosedTab.Type

/**
 * The Favorites, then the Pinned tabs and folders, then the Today tabs, in the sidebar's order: each
 * folder before what it holds. A file from before folders is a list of tabs alone.
 */
export const SavedTabsEntry = Schema.Union([SavedTab, SavedFolder])
export const SavedTabs = Schema.Array(SavedTabsEntry)
export type SavedTabs = typeof SavedTabs.Type

/** Whether the saved entry is a tab rather than a folder. */
export const isSavedTab = (entry: SavedTabs[number]): entry is SavedTab => !("kind" in entry)

/** How many closed tabs a profile can bring back with ⇧⌘T; the oldest are forgotten. */
export const MAX_CLOSED_TABS = 25

/** Where the tab sits: its zone, and its place among that zone's tabs, as `moveTab` counts it. */
export const placeInZone = (
	order: ReadonlyArray<Placed>,
	id: TabId,
): { readonly zone: TabZone; readonly index: number } | undefined => {
	const placed = order.find((each) => each.id === id)
	if (placed === undefined) return undefined
	const inZone = sidebarOrder(order).filter((each) => each.zone === placed.zone)
	return { zone: placed.zone, index: inZone.indexOf(placed) }
}

/** The closed tabs with `closed` on top, the one ⇧⌘T brings back next. */
export const withClosed = <T>(stack: ReadonlyArray<T>, closed: T): Array<T> =>
	[...stack, closed].slice(-MAX_CLOSED_TABS)
