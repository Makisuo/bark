/**
 * Find in page: the find bar (`Overlay.Find`) over the active tab, and its search in that tab's page.
 * The bar's counts live in the overlay, which `setOverlay` changes and publishes; what is being searched for,
 * and in which tab, is this module's own.
 */
import { Overlay, type TabId } from "@bark/protocol"
import type { Page } from "@bark/engine"
import type { Effect } from "effect"

export interface FindOptions {
	readonly overlay: () => Overlay | null
	/** Puts `next` in the overlay's place and sends the UI the state. */
	readonly setOverlay: (next: Overlay) => void
	/** Opens `next` as the overlay, taking the keyboard. */
	readonly openOverlay: (next: Overlay) => void
	/** Gives the overlay's view the keyboard. */
	readonly focusOverlay: () => void
	/** The tab on screen, which the bar searches. */
	readonly activeTab: () => TabId | null
	/** The page of a tab that has one. */
	readonly pageOf: (id: TabId) => Page | undefined
	/** Runs an effect without waiting for it. */
	readonly runFork: (effect: Effect.Effect<unknown, unknown>) => void
}

/** What the engine said of a search (`PageEvent.FoundInPage`). */
interface Found {
	readonly requestId: number
	readonly matches: number
	readonly active: number
	readonly uncounted?: boolean
	readonly rect?: { readonly top: number; readonly bottom: number }
}

/**
 * Scrolls the page's own scroller to a match that lies out of view (`top` and `bottom` are its place in
 * the viewport, in the page's CSS pixels), to a third of the way down. Chromium before 160 finds a match
 * without scrolling to it. Chromium 160 and WebKit scroll themselves, and say no place.
 */
const scrollToMatch = ({ top, bottom }: { readonly top: number; readonly bottom: number }) =>
	`(()=>{const h=innerHeight;if(${top}<0||${bottom}>h)scrollBy({top:${top}-h/3,behavior:"instant"})})()`

export const makeFind = ({
	overlay,
	setOverlay,
	openOverlay,
	focusOverlay,
	activeTab,
	pageOf,
	runFork,
}: FindOptions) => {
	/**
	 * The find bar's search while it is open: the tab it searches, the text it last searched for (empty
	 * before the first), the engine's id for that request, whose `FoundInPage` answers count, and the match
	 * it scrolled the page to. The engine says a match's place once or twice, each time from where the page
	 * was then: scrolling by it again would overshoot.
	 */
	let finding: { tab: TabId; text: string; requestId: number; scrolledTo?: number } | null = null
	/** How many times ⌘F was pressed: `Overlay.Find.request`. */
	let requests = 0

	/**
	 * Opens the find bar over the active tab, or, open already, gives its field the keyboard again with
	 * its text selected. Opened, the bar searches again for what it last had in its field.
	 */
	const open = () => {
		const id = activeTab()
		if (id === null) return
		requests += 1
		const shown = overlay()
		if (Overlay.guards.Find(shown)) {
			focusOverlay()
			return setOverlay({ ...shown, request: requests })
		}
		openOverlay(Overlay.cases.Find.make({ request: requests, searched: false, matches: 0, active: 0 }))
		finding = { tab: id, text: "", requestId: -1 }
	}

	/**
	 * Searches the find bar's page for `text`. The text it last searched for steps to the next match (or the
	 * one before), and new text starts a new search from the selection. Empty text clears it.
	 */
	const search = (text: string, forward: boolean) => {
		const shown = overlay()
		if (!Overlay.guards.Find(shown) || finding === null) return
		const contents = pageOf(finding.tab)
		if (contents === undefined) return
		if (text === "") {
			contents.stopFinding("Clear")
			finding = { tab: finding.tab, text: "", requestId: -1 }
			return setOverlay(
				Overlay.cases.Find.make({ request: shown.request, searched: false, matches: 0, active: 0 }),
			)
		}
		const requestId = contents.find(text, forward, text !== finding.text)
		finding = { tab: finding.tab, text, requestId }
	}

	/** Ends the bar's search: the highlights go, and the match it was on stays selected, as in Chrome. */
	const stop = () => {
		const contents = finding === null ? undefined : pageOf(finding.tab)
		finding = null
		contents?.stopFinding("Keep")
	}

	return {
		open,
		search,
		/** ⌘G and ⇧⌘G: the next or previous match, or the find bar when there is nothing to step through. */
		again: (forward: boolean) =>
			Overlay.guards.Find(overlay()) && finding !== null && finding.text !== ""
				? search(finding.text, forward)
				: open(),
		/** The engine counted the matches of a search; only the bar's latest search is shown. */
		found: (id: TabId, result: Found) => {
			const shown = overlay()
			if (!Overlay.guards.Find(shown) || finding?.tab !== id || result.requestId !== finding.requestId)
				return
			const contents = pageOf(id)
			if (contents !== undefined && result.rect !== undefined && finding.scrolledTo !== result.active) {
				finding.scrolledTo = result.active
				// The engine's pixels are the page's enlarged by its zoom; the page scrolls by its own.
				const zoom = contents.zoom()
				runFork(
					contents.run(
						scrollToMatch({ top: result.rect.top / zoom, bottom: result.rect.bottom / zoom }),
					),
				)
			}
			setOverlay(
				Overlay.cases.Find.make({
					request: shown.request,
					searched: true,
					matches: result.matches,
					active: result.active,
					...(result.uncounted === true && { uncounted: true }),
				}),
			)
		},
		stop,
		/** The tab the bar searches, while it is open. */
		tab: () => finding?.tab ?? null,
	}
}
