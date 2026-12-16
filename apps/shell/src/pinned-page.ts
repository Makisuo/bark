/**
 * The page a Favorite or Pinned tab is pinned to, as Arc keeps it (Cra's `savedURL`, RE § "A pinned tab
 * away from its page"): where the tab goes back to when it is closed, and what its row shows while it is
 * somewhere else. Pure, so it is tested without the browser.
 */
import type { TabId, TabZone } from "@bark/protocol"
import type { History } from "./browser-model.ts"

export interface Pin {
	readonly url: string
	readonly title: string
	readonly favicon: string | null
	/**
	 * Where loading `url` last came to rest when that was somewhere else: a pin that redirects (a sign-in
	 * page, `example.com` to `www.example.com`) is still home there. `null` until it has.
	 */
	readonly landed: string | null
}

/** A pin on the page the tab is on now. */
export const pinOf = (page: {
	readonly url: string
	readonly title: string
	readonly favicon: string | null
}): Pin => ({
	url: page.url,
	title: page.title,
	favicon: page.favicon,
	landed: null,
})

/** Whether a tab on `url` is on its pinned page: a Today tab, with no pin, never is away. */
export const atPin = (pin: Pin | null, url: string): boolean =>
	pin === null || url === pin.url || url === pin.landed

/**
 * The pin a tab in `zone` keeps: a Today tab has none, and a tab coming into Favorites or Pinned is pinned
 * to the page it is on.
 */
export const pinIn = (
	zone: TabZone,
	pin: Pin | null,
	page: () => { readonly url: string; readonly title: string; readonly favicon: string | null },
): Pin | null => (zone === "Today" ? null : (pin ?? pinOf(page())))

/**
 * The pin as its page names itself while the tab is on it: a tab pinned before its page loaded takes its
 * title and icon once they come. Away, it is left as it was.
 */
export const pinOnPage = (
	pin: Pin | null,
	page: { readonly url: string; readonly title: string; readonly favicon: string | null },
): Pin | null => {
	if (pin === null || !atPin(pin, page.url)) return pin
	const title = page.title === "" ? pin.title : page.title
	const favicon = page.favicon ?? pin.favicon
	return title === pin.title && favicon === pin.favicon ? pin : { ...pin, title, favicon }
}

/**
 * A sleeping tab's history with its pinned page as the next page, so it wakes there and Back goes to where
 * it was, as Back to Pinned URL is a navigation in Arc. Forward is let go, as any new page lets it go.
 */
export const historyGoingTo = (history: History | null, url: string, title: string): History | null => {
	if (history === null || history.entries.length === 0) return null
	const entries = [...history.entries.slice(0, history.index + 1), { url, title }]
	return { entries, index: entries.length - 1 }
}

/** A tab that could be shown in place of one closed and kept pinned. */
export interface Candidate {
	readonly id: TabId
	readonly zone: TabZone
	/** Whether it has a page now. */
	readonly awake: boolean
	readonly lastShown: number
}

/**
 * The tab shown when the open Favorite or Pinned tab is closed and kept, as in Arc: the one used before it.
 * Favorites and Pinned tabs that were closed are passed over, or two of them would hand the window back
 * and forth; a Today tab counts asleep or not, since it is still open. `undefined` when there is none.
 */
export const previousTab = (candidates: ReadonlyArray<Candidate>, closing: TabId): TabId | undefined => {
	let best: Candidate | undefined
	for (const each of candidates) {
		if (each.id === closing || (each.zone !== "Today" && !each.awake)) continue
		if (best === undefined || each.lastShown > best.lastShown) best = each
	}
	return best?.id
}
