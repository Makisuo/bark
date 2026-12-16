/**
 * Split View, as Arc's: two to four tabs side by side in the page's place, with a divider between each
 * pair that drags to resize them. A split is one row in the sidebar. Which pane is focused is the profile's
 * active tab, so the address bar, the site controls and every action act on it. Pure, so the shell and
 * the UI lay the panes out the same way and both are tested without a window.
 */
import { Match, Schema } from "effect"
import type { Split, TabId, TabZone } from "./index.ts"
import { CONTENT_INSET } from "./sidebar.ts"

export const SplitId = Schema.String.pipe(Schema.brand("SplitId"))
export type SplitId = typeof SplitId.Type

/** The most tabs one split shows side by side. */
export const MAX_SPLIT_TABS = 4

/** The gap between two panes, where their divider is: the same as the gap round the page. */
export const SPLIT_GAP = CONTENT_INSET

/**
 * The shortest a pane can be along its split, in CSS pixels: Arc's `minimumPaneWidth`, 220 pt, which is
 * also what Expand Current Split leaves the other panes (Arc 1.172.2, measured in windows 1200 and 1728
 * wide).
 */
export const MIN_PANE_LENGTH = 220

/**
 * The shortest a pane can be in a split of `count` panes sharing `room` (their length less the gaps):
 * Arc's `MIN_PANE_LENGTH` wherever every pane fits it, else half an even share, so a split with no room
 * for Arc's minimum (four panes stacked in a window 860 tall) can still be dragged and expanded.
 */
export const paneMinimum = (room: number, count: number): number =>
	count < 1 || room <= 0 || MIN_PANE_LENGTH * count <= room ? MIN_PANE_LENGTH : room / count / 2

/** Which edge of the page a tab dropped on it joins the split at. */
export const SplitSide = Schema.Literals(["Left", "Right"])
export type SplitSide = typeof SplitSide.Type

/**
 * Which way a split's panes sit, as Arc's `layoutOrientation`: side by side (`Horizontal`, dividers
 * dragged left and right) or stacked top to bottom (`Vertical`).
 */
export const SplitOrientation = Schema.Literals(["Horizontal", "Vertical"])
export type SplitOrientation = typeof SplitOrientation.Type

/** `horizontal` for a split side by side, `vertical` for one stacked: a length or a coordinate along it. */
export const alongSplit = <A>(orientation: SplitOrientation, horizontal: A, vertical: A): A => {
	const along = { Horizontal: horizontal, Vertical: vertical } satisfies Record<SplitOrientation, A>
	return along[orientation]
}

/** The other orientation: Flip Split View. */
export const flipped = (orientation: SplitOrientation): SplitOrientation =>
	Match.value(orientation).pipe(
		Match.when("Horizontal", (): SplitOrientation => "Vertical"),
		Match.when("Vertical", (): SplitOrientation => "Horizontal"),
		Match.exhaustive,
	)

/** `count` equal shares. */
export const evenSizes = (count: number): Array<number> =>
	Array.from({ length: Math.max(0, count) }, () => 1 / Math.max(1, count))

/**
 * The shares scaled to add up to 1, for `count` panes. Shares of the wrong count, or with one that is not
 * a positive number, are even instead.
 */
export const normalSizes = (sizes: ReadonlyArray<number>, count: number): Array<number> => {
	if (sizes.length !== count || sizes.some((size) => !Number.isFinite(size) || size <= 0))
		return evenSizes(count)
	const total = sizes.reduce((sum, size) => sum + size, 0)
	return sizes.map((size) => size / total)
}

/** The shares with the pane at `index` gone, the rest growing into its room in proportion. */
export const withoutPane = (sizes: ReadonlyArray<number>, index: number): Array<number> =>
	normalSizes(
		sizes.filter((_, at) => at !== index),
		Math.max(0, sizes.length - 1),
	)

/**
 * The shares after the divider right of pane `index` moved by `delta`, a share of the panes' width.
 * Neither pane beside it goes under `min`; the others keep theirs.
 */
export const dragDivider = (
	sizes: ReadonlyArray<number>,
	index: number,
	delta: number,
	min: number,
): Array<number> => {
	const left = sizes[index]
	const right = sizes[index + 1]
	if (left === undefined || right === undefined) return [...sizes]
	const lowest = Math.min(0, min - left)
	const highest = Math.max(0, right - min)
	const moved = Math.min(highest, Math.max(lowest, delta))
	return sizes.map((size, at) => (at === index ? left + moved : at === index + 1 ? right - moved : size))
}

/**
 * Arc's Expand Current Split: the pane at `index` takes everything the others leave, and each other pane
 * keeps only `min` of the `room` the panes share (its length less the gaps). With no room for that, the
 * shares are even. A second Expand changes nothing, and expanding another pane swaps them.
 */
export const expandedSizes = (count: number, index: number, room: number, min: number): Array<number> => {
	if (count < 2 || index < 0 || index >= count || room <= 0 || min * count >= room) return evenSizes(count)
	const other = min / room
	return Array.from({ length: count }, (_, at) => (at === index ? 1 - other * (count - 1) : other))
}

/**
 * The split's tabs with `a` and `b` in each other's place, as Arc's Swap Panes: the places keep their
 * shares, so a 70 | 30 split swapped is still 70 | 30 with the pages the other way round. `undefined`
 * when either is not one of its tabs, or they are the same tab.
 */
export const swappedTabs = <T>(tabs: ReadonlyArray<T>, a: T, b: T): Array<T> | undefined => {
	const i = tabs.indexOf(a)
	const j = tabs.indexOf(b)
	if (a === b || i < 0 || j < 0) return undefined
	return tabs.map((tab, at) => (at === i ? b : at === j ? a : tab))
}

export interface Span {
	readonly x: number
	readonly width: number
}

/**
 * Where each pane sits across `width` pixels starting at `x`, with `gap` between each: the shares are of
 * what the gaps leave. Edges are whole pixels and the panes fill the width exactly.
 */
export const paneSpans = (
	x: number,
	width: number,
	sizes: ReadonlyArray<number>,
	gap: number,
): Array<Span> => {
	const room = Math.max(0, width - gap * Math.max(0, sizes.length - 1))
	let before = 0
	return sizes.map((size, index) => {
		const start = Math.round(before * room)
		before += size
		const end = index === sizes.length - 1 ? room : Math.round(before * room)
		return { x: x + start + gap * index, width: Math.max(0, end - start) }
	})
}

/**
 * The Today tabs Clear Today sweeps away. As in Arc, the tab in front stays, and with it the rest of its
 * split, so clearing never takes the page being read.
 */
export const clearedToday = <T extends { readonly id: TabId; readonly zone: TabZone }>(
	tabs: ReadonlyArray<T>,
	splits: ReadonlyArray<Split>,
	activeTabId: TabId | null,
): ReadonlyArray<T> => {
	const front = activeTabId === null ? [] : [activeTabId]
	const kept =
		splits.find((split) => activeTabId !== null && split.tabs.includes(activeTabId))?.tabs ?? front
	return tabs.filter((tab) => tab.zone === "Today" && !kept.includes(tab.id))
}
