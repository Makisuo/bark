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

/** The tab the player shows: not `shown`, heard since it loaded, sounding now before paused, latest first. */
export const playingTab = <T extends MediaTab>(tabs: Iterable<T>, shown: TabId | null): T | undefined => {
	let best: T | undefined
	for (const tab of tabs) {
		if (tab.id === shown || tab.heardAt === null) continue
		if (
			best === undefined ||
			(tab.audible && !best.audible) ||
			(tab.audible === best.audible && tab.heardAt > (best.heardAt ?? -Infinity))
		)
			best = tab
	}
	return best
}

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
		title: media === null || media.title === "" ? tab.title : media.title,
		artist: media?.artist ?? "",
		site: siteOf(tab.url),
		artwork: (media?.artwork == null ? null : artwork(media.artwork)) ?? tab.favicon,
		playing: tab.audible || media?.playing === true,
		muted: tab.muted,
		canPrevious: media?.canPrevious === true,
		canNext: media?.canNext === true,
	}
}
