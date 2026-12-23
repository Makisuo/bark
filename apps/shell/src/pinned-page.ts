/**
 * The page a Favorite or Pinned tab is pinned to, as in Arc (its `savedURL`): where the tab goes back to
 * when it is closed, and what its row shows while it is somewhere else. Pure, so it is tested without the
 * browser.
 */
import { withoutTab } from "@bark/browser-state/tabs"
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

/**
 * How long after its pinned page loads a move within the document keeps a tab home (`OpenTab.homeUntil`):
 * long enough for an app to put its route on the address as it starts, short of a person's first click.
 */
export const SETTLING_HOME_MS = 3000

/** Whether two addresses are the same page: a fragment (`#inbox`) is a place on it, not another. */
export const samePage = (a: string, b: string): boolean => withoutFragment(a) === withoutFragment(b)

const withoutFragment = (url: string) => {
	const at = url.indexOf("#")
	return at === -1 ? url : url.slice(0, at)
}

/** Whether two addresses are on one site: the same host, `www.` or not. */
const sameSite = (a: string, b: string): boolean => {
	const host = (url: string) => URL.parse(url)?.hostname.replace(/^www\./, "") ?? url
	return host(a) === host(b)
}

/** Whether a tab on `url` is on its pinned page: a Today tab, with no pin, never is away. */
export const atPin = (pin: Pin | null, url: string): boolean =>
	pin === null || samePage(url, pin.url) || (pin.landed !== null && samePage(url, pin.landed))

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
 * title and icon once they come. Away, it is left as it was, and so it is on a page its pin redirected to
 * on another site (a sign-in page), which is home but does not name the pin.
 */
export const pinOnPage = (
	pin: Pin | null,
	page: { readonly url: string; readonly title: string; readonly favicon: string | null },
): Pin | null => {
	if (pin === null || !atPin(pin, page.url) || !sameSite(page.url, pin.url)) return pin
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

/** A tab that could be shown in place of one that closes. */
export interface Candidate {
	readonly id: TabId
	readonly zone: TabZone
	/** Whether it has a page now. */
	readonly awake: boolean
	/** When it was last on screen, or `null` if it never has been (opened in the background). */
	readonly shownAt: number | null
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
		// A tab never on screen was never used: it comes after every one that was.
		if (best === undefined || (each.shownAt ?? -1) > (best.shownAt ?? -1)) best = each
	}
	return best?.id
}

/**
 * The tab shown when the open tab is closed and taken out of the sidebar: the Today tab at its place, or the
 * one above it. With no Today tab there it is the tab used before (`previousTab`), so closing the last Today
 * tab does not open a Favorite or Pinned tab that was closed. `null` when nothing is left open.
 */
export const tabAfterClosing = (candidates: ReadonlyArray<Candidate>, closing: TabId): TabId | null => {
	const beside = withoutTab(candidates, closing, closing).activeTabId
	const isToday = candidates.some((each) => each.id === beside && each.zone === "Today")
	return isToday ? beside : (previousTab(candidates, closing) ?? null)
}
