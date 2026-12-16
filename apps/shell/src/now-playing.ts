/**
 * Which tabs the sidebar's media players show, and what each shows, as in Arc: of the tabs off screen whose
 * page has played media a player is for, those making sound now before those that were paused, and the
 * latest heard first. Pure, so it is tested without an engine; `browser.ts` gives it the tabs.
 */
import type { FrameMedia, MediaReport, NowPlaying, TabId } from "@bark/protocol"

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
	/** When `media` came, in milliseconds since the epoch. */
	readonly mediaAt: number
	/** What the frames inside its page say of their media together (`framesMedia`), or `null` when none did. */
	readonly frameMedia: Pick<FrameMedia, "lasting" | "pictureInPicture"> | null
}

/**
 * What the frames inside a page say together, from each one's last report: a player when any plays one, and
 * floating when any frame's video floats. `null` when none says anything now.
 */
export const framesMedia = (
	frames: Iterable<FrameMedia>,
): Pick<FrameMedia, "lasting" | "pictureInPicture"> | null => {
	const all = [...frames]
	return all.length === 0
		? null
		: {
				lasting: all.some((each) => each.lasting),
				pictureInPicture: all.some((each) => each.pictureInPicture),
			}
}

/**
 * Whether the tab has media a player is for: a media element longer than a chime, a stream, or a Media
 * Session the page named, in the page or in a frame of it. A notification's ding or a page's Web Audio
 * alone makes sound, and the tab's speaker, but no player, as Chrome's media controls count it.
 */
export const hasPlayer = (tab: MediaTab) => tab.media?.lasting === true || tab.frameMedia?.lasting === true

/** Whether the tab's video is in Picture in Picture: it floats on screen already, and needs no player. */
const floating = (tab: MediaTab) =>
	tab.media?.pictureInPicture === true || tab.frameMedia?.pictureInPicture === true

/** Whether the tab is playing: making sound, or its page says so through a quiet passage. */
export const isPlaying = (tab: Pick<MediaTab, "audible" | "media">) =>
	tab.audible || tab.media?.playing === true

/** How many players the sidebar stacks at most; past this the least recent are left out. */
export const MAX_PLAYERS = 4

/**
 * The tabs the player stacks, front first: not one of the `shown` tabs (the page on screen, or each pane of
 * its split), heard since it loaded, with media a player is for (`hasPlayer`) that is not floating in
 * Picture in Picture, playing before paused, latest first, at most `MAX_PLAYERS`.
 */
export const playingTabs = <T extends MediaTab>(
	tabs: Iterable<T>,
	shown: ReadonlyArray<TabId>,
): ReadonlyArray<T> =>
	[...tabs]
		.filter((tab) => !shown.includes(tab.id) && tab.heardAt !== null && hasPlayer(tab) && !floating(tab))
		.sort((a, b) => Number(isPlaying(b)) - Number(isPlaying(a)) || (b.heardAt ?? 0) - (a.heardAt ?? 0))
		.slice(0, MAX_PLAYERS)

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
 * where it did not. The icon goes with the artwork, not in its place: an icon is drawn at its own size, and
 * stretched over the artwork's tile it would blur. Media playing in a frame of another site reports
 * nothing, so a tab making sound counts as playing whatever its page said.
 */
export const nowPlayingOf = (tab: MediaTab, artwork: (src: string) => string | null): NowPlaying => {
	const { media } = tab
	return {
		tabId: tab.id,
		title: (media === null || media.title === "" ? tab.title : media.title).slice(0, MAX_TEXT),
		artist: (media?.artist ?? "").slice(0, MAX_TEXT),
		site: siteOf(tab.url),
		artwork: media?.artwork == null ? null : artwork(media.artwork),
		favicon: tab.favicon,
		playing: isPlaying(tab),
		muted: tab.muted,
		canPrevious: media?.canPrevious === true,
		canNext: media?.canNext === true,
		position: media?.position ?? 0,
		positionAt: tab.mediaAt,
		duration: media?.duration ?? null,
		rate: media?.rate ?? 1,
		video: media?.video === true,
	}
}
