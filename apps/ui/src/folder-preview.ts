/**
 * The folder preview's measures and rows, after Arc's: a card 240 wide, 4 to the right of the sidebar,
 * centred on the folder's header and kept 18 inside the window. Its search field is 48 tall over a rule,
 * its rows 45 apart from 4 under the rule, and it is as tall as its rows, up to 320, past which they scroll.
 */
import type { Rect, Tab, TabId } from "@bark/protocol"
import { titleOf } from "./tabs.ts"

export const PREVIEW = {
	width: 240,
	/** From the sidebar's right edge. */
	gap: 4,
	/** The least room it keeps from the window's top and foot. */
	margin: 18,
	search: 48,
	row: 45,
	/** The search field and its rule, and the room above and below the rows. */
	chrome: 53,
	maxHeight: 320,
	/** How long the pointer rests on a collapsed folder before its preview opens. */
	hoverMs: 450,
} as const

/** How tall the card is for `rows` rows: a search with nothing found still has the line that says so. */
export const previewHeight = (rows: number) =>
	Math.min(PREVIEW.maxHeight, PREVIEW.chrome + PREVIEW.row * Math.max(1, rows))

/**
 * Where the card goes: beside the sidebar, whose right edge is `sidebar`, centred on the header at
 * `anchor`, and kept `PREVIEW.margin` inside a window `height` tall.
 */
export const previewBox = (anchor: Rect, sidebar: number, rows: number, height: number) => {
	const tall = previewHeight(rows)
	const centred = anchor.y + anchor.height / 2 - tall / 2
	const top = Math.max(PREVIEW.margin, Math.min(centred, height - PREVIEW.margin - tall))
	return { left: sidebar + PREVIEW.gap, top, width: PREVIEW.width, height: tall }
}

/**
 * The tabs the preview lists, in `order` (the one last shown first), less those whose title and address
 * both miss `query`, which is matched without regard to case.
 */
export const previewRows = (
	tabs: ReadonlyArray<Tab>,
	order: ReadonlyArray<TabId>,
	query: string,
): Array<Tab> => {
	const byId = new Map(tabs.map((tab) => [tab.id, tab]))
	const wanted = query.trim().toLowerCase()
	return order.flatMap((id) => {
		const tab = byId.get(id)
		if (tab === undefined) return []
		if (wanted === "") return [tab]
		const found = [titleOf(tab), tab.title, tab.url].some((text) => text.toLowerCase().includes(wanted))
		return found ? [tab] : []
	})
}
