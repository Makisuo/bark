/**
 * Which tab the sidebar's media player shows, and what it shows of it, as in Arc: of the tabs off screen
 * whose page has made sound, one making sound now before one that was paused, and the latest heard first.
 * Pure, so it is tested without Electron; `browser.ts` gives it the tabs.
 */
import type { MediaReport, NowPlaying, TabId } from "@bark/protocol"

export interface MediaTab {
	readonly id: TabId
	readonly title: string
	readonly url: string
	/** Its icon as the UI shows it, for a page whose session gives no artwork. */
	readonly favicon: string | null
	readonly audible: boolean
	readonly muted: boolean
	/** When its page last made sound, or `null` when it has not since it loaded. */
	readonly heardAt: number | null
	/** What its page said of its media, or `null` when it has said nothing. */
	readonly media: MediaReport | null
}

/** Whether the tab is playing: making sound, or its page says so through a quiet passage. */
const playingNow = (tab: MediaTab) => tab.audible || tab.media?.playing === true

/**
 * The tab the player shows: not one of the `shown` tabs (the page on screen, or each pane of its split),
 * heard since it loaded, playing before paused, latest first.
 */
export const playingTab = <T extends MediaTab>(
	tabs: Iterable<T>,
	shown: ReadonlyArray<TabId>,
): T | undefined => {
	let best: T | undefined
	for (const tab of tabs) {
		if (shown.includes(tab.id) || tab.heardAt === null) continue
		if (
			best === undefined ||
			(playingNow(tab) && !playingNow(best)) ||
			(playingNow(tab) === playingNow(best) && tab.heardAt > (best.heardAt ?? -Infinity))
		)
			best = tab
	}
	return best
}

/** What a page names its media is shown on one line: past this it is cut. */
const MAX_TEXT = 300

/** The page's host without `www.`, as the player names the site; the URL itself when it has none. */
export const siteOf = (url: string) => {
	try {
		const { hostname } = new URL(url)
		return hostname === "" ? url : hostname.replace(/^www\./, "")
	} catch {
		return url
	}
}

/**
 * What the player shows of the tab: the session's metadata where the page set it, the tab's title and icon
 * where it did not. Media playing in a frame of another site reports nothing, so a tab making sound
 * counts as playing whatever its page said.
 */
export const nowPlayingOf = (tab: MediaTab, artwork: (src: string) => string | null): NowPlaying => {
	const { media } = tab
	return {
		tabId: tab.id,
		title: (media === null || media.title === "" ? tab.title : media.title).slice(0, MAX_TEXT),
		artist: (media?.artist ?? "").slice(0, MAX_TEXT),
		site: siteOf(tab.url),
		artwork: (media?.artwork == null ? null : artwork(media.artwork)) ?? tab.favicon,
		playing: playingNow(tab),
		muted: tab.muted,
		canPrevious: media?.canPrevious === true,
		canNext: media?.canNext === true,
	}
}
