/**
 * The order the tab switcher (⌃⇥, Arc's `ModalItemSwitcher`) lists tabs in: the tab on screen first, then the
 * others by when each was last on screen, newest first. A split is one card, as recent as its newest pane, and
 * picking it goes back to the pane used last. Only this session's tabs count: one last shown before Bark started
 * stays out until it is shown again (Cra #1576, after Arc 1.177). Arc's help centre lists the five most recent.
 *
 * Pure, with the time Bark started handed in, so it is tested without a browser.
 */
import type { TabId } from "@bark/protocol"

/** How many cards the switcher shows, as Arc's: five. */
const RECENT_TAB_CARDS = 5

/** How long ⌃⇥ waits before the switcher shows, as Arc's (its panel came 0.18 to 0.26 s after the key): a tap switches with none. */
export const TAB_SWITCHER_SHOW_MS = 200

export interface RecentEntry {
	readonly id: TabId
	/** When the tab was last on screen, or when it opened in the background; `undefined` for never. */
	readonly lastShown: number | undefined
	/** The split the tab is a pane of. */
	readonly split?: string
}

/**
 * The tabs the switcher's cards go to, newest first, the one on screen (`current`) first. `entries` are in the
 * sidebar's order, which breaks ties. `since` is when this session began.
 */
export const recentTabs = (
	entries: ReadonlyArray<RecentEntry>,
	current: TabId | null,
	since: number,
	limit = RECENT_TAB_CARDS,
): ReadonlyArray<TabId> => {
	interface Card {
		readonly order: number
		panes: Array<TabId>
		newest: { readonly id: TabId; readonly at: number } | null
	}
	const cards = new Map<string, Card>()
	entries.forEach((entry, order) => {
		const key = entry.split ?? entry.id
		const card = cards.get(key) ?? { order, panes: [], newest: null }
		cards.set(key, card)
		card.panes.push(entry.id)
		const at =
			entry.id === current
				? Math.max(entry.lastShown ?? since, since)
				: entry.lastShown !== undefined && entry.lastShown >= since
					? entry.lastShown
					: undefined
		if (at !== undefined && (card.newest === null || at > card.newest.at))
			card.newest = { id: entry.id, at }
	})
	const holdsCurrent = (card: Card) => current !== null && card.panes.includes(current)
	return [...cards.values()]
		.flatMap((card) => (card.newest === null ? [] : [{ card, newest: card.newest }]))
		.sort(
			(a, b) =>
				Number(holdsCurrent(b.card)) - Number(holdsCurrent(a.card)) ||
				b.newest.at - a.newest.at ||
				a.card.order - b.card.order,
		)
		.slice(0, limit)
		.map(({ card, newest }) => (current !== null && holdsCurrent(card) ? current : newest.id))
}

/** The card `by` steps from `index` among `count`, wrapping at both ends as Arc's do. */
export const stepCard = (index: number, by: number, count: number): number =>
	count === 0 ? 0 : (((index + by) % count) + count) % count
