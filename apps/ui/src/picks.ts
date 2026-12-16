/**
 * Tabs picked in the sidebar with ⌘-click and ⇧-click, as Arc's and Finder's rows are: they drag together and
 * share one menu (`ShowTabMenu` with `picks`). Pure, so it is tested without the UI.
 *
 * The picks are the UI's own: the shell never hears of them until they are dragged or their menu opens. They
 * end with a plain click or Escape, and lose any tab that leaves the list or goes into a split (a split's row
 * draws no picks, as in Cra), so a menu row that moves, splits or archives them ends them with no word back.
 */
import type { TabId } from "@bark/protocol"
import { Match } from "effect"

export interface Picks {
	/** The picked tabs, in the order they were picked; `inOrder` puts them in the sidebar's. */
	readonly ids: ReadonlyArray<TabId>
	/** The row a ⇧-click extends from: the last one ⌘-clicked, or the open tab. */
	readonly anchor: TabId | null
}

export const NO_PICKS: Picks = { ids: [], anchor: null }

/** A ⌘-click toggles one row; a ⇧-click adds every row from the anchor to it. */
export type PickMode = "Toggle" | "Range"

/**
 * What a ⌘-click (`"Toggle"`) or a ⇧-click (`"Range"`) on `id` picks, among the rows `order` lists in the
 * sidebar's order. As in Finder, the open tab is picked too when picking starts; ⌘ adds or takes away one row,
 * and ⇧ adds every row from the anchor to the one clicked. A row that cannot be picked changes nothing.
 */
export const pick = (
	picks: Picks,
	order: ReadonlyArray<TabId>,
	open: TabId | null,
	id: TabId,
	mode: PickMode,
): Picks => {
	if (!order.includes(id)) return picks
	const start = picks.ids.length === 0 && open !== null && order.includes(open) ? [open] : picks.ids
	return Match.value(mode).pipe(
		Match.when("Range", () => {
			// From the anchor, or the open tab; with neither among the rows, the row clicked is the next anchor.
			const anchor = [picks.anchor, open].find((each) => each !== null && order.includes(each)) ?? id
			const from = order.indexOf(anchor)
			const to = order.indexOf(id)
			const run = order.slice(Math.min(from, to), Math.max(from, to) + 1)
			return { ids: [...new Set([...start, ...run])], anchor }
		}),
		Match.when("Toggle", () => {
			const ids = start.includes(id) ? start.filter((each) => each !== id) : [...start, id]
			return ids.length === 0 ? NO_PICKS : { ids, anchor: id }
		}),
		Match.exhaustive,
	)
}

/** The picks still in `order`: a tab closed, archived, moved to another profile or put in a split is let go. */
export const keptPicks = (picks: Picks, order: ReadonlyArray<TabId>): Picks => {
	if (picks.ids.length === 0) return picks
	const ids = picks.ids.filter((id) => order.includes(id))
	const anchor = picks.anchor !== null && order.includes(picks.anchor) ? picks.anchor : null
	if (ids.length === picks.ids.length && anchor === picks.anchor) return picks
	return ids.length === 0 ? NO_PICKS : { ids, anchor }
}

/** The picks in the sidebar's order. */
export const inOrder = (picks: Picks, order: ReadonlyArray<TabId>): ReadonlyArray<TabId> =>
	order.filter((id) => picks.ids.includes(id))

/**
 * What a drag of `id`, or its menu, acts on: every pick in the sidebar's order when it is one of two or more,
 * or `undefined` for the tab alone.
 */
export const pickedWith = (
	picks: Picks,
	order: ReadonlyArray<TabId>,
	id: TabId,
): ReadonlyArray<TabId> | undefined => {
	if (!picks.ids.includes(id)) return undefined
	const ordered = inOrder(picks, order)
	return ordered.length > 1 ? ordered : undefined
}
