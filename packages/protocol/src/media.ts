/**
 * The sidebar's media player, as Arc's: the media a tab other than the one on screen is playing, from the
 * page's Media Session when it sets one. A tab's page reports its media from its preload
 * (`MediaReport`), the shell picks the tab the player shows (`NowPlaying`), and the player's buttons come
 * back as `MediaAction`s. `NowPlaying` is in `index.ts`, beside the tabs it names.
 */
import { Schema } from "effect"

/** What the player's buttons ask the page for. */
export const MediaAction = Schema.Literals(["Play", "Pause", "PreviousTrack", "NextTrack"])
export type MediaAction = typeof MediaAction.Type

/**
 * What a page says of its media: the Media Session's metadata (empty strings for what it leaves out),
 * whether it is playing, and whether it can skip tracks. Sent by the tabs' preload, from the main frame,
 * once the page plays media or sets its session, and whenever one of these changes.
 */
export const MediaReport = Schema.Struct({
	title: Schema.String,
	artist: Schema.String,
	album: Schema.String,
	/** The largest of the session's artwork, as an absolute URL, or `null` when it gives none. */
	artwork: Schema.NullOr(Schema.String),
	playing: Schema.Boolean,
	/**
	 * The page set handlers for these. Without one, play and pause act on media elements, and a page has
	 * no track to skip to.
	 */
	canPlay: Schema.Boolean,
	canPause: Schema.Boolean,
	canPrevious: Schema.Boolean,
	canNext: Schema.Boolean,
	/**
	 * Where it is in its media, in seconds, when the report was sent: from the session's position state
	 * where the page set one, or from the media element that played last.
	 */
	position: Schema.Finite,
	/** How long its media is, in seconds, or `null` for a live stream or media not loaded yet. */
	duration: Schema.NullOr(Schema.Finite),
	/** How fast it plays: 1 at normal speed. */
	rate: Schema.Finite,
	/** Whether what it plays is a video, which Picture in Picture can float. */
	video: Schema.Boolean,
	/**
	 * Whether the page played something a player is for (`FrameMedia.lasting`), or set its session's
	 * metadata. A ding or a page's Web Audio alone is not, and makes no player.
	 */
	lasting: Schema.Boolean,
	/** Whether a video of the page is in Picture in Picture now. */
	pictureInPicture: Schema.Boolean,
})
export type MediaReport = typeof MediaReport.Type

/**
 * How Widevine's module failed a playback in a frame of a Chromium page, once its keys went to a media
 * element: it refused the licence before any licence worked in the frame (`Refused`), or every key of every
 * open session of the playback came back `internal-error` (`KeysFailed`).
 */
export const WidevineFailureReason = Schema.Literals(["Refused", "KeysFailed"])
export type WidevineFailureReason = typeof WidevineFailureReason.Type

/**
 * A Chromium page's word that its Widevine failed (`widevine-page.ts`), on `Channel.widevine`, with the
 * origin of the frame that says so. Any page can say it: the shell only ever asks the person.
 */
export const WidevineFailure = Schema.Struct({ reason: WidevineFailureReason, origin: Schema.String })
export type WidevineFailure = typeof WidevineFailure.Type

/**
 * What a frame inside the page says of its media, for a player embedded from another site (a YouTube
 * player in an article): only whether it plays something a player is for, and whether its video is in
 * Picture in Picture. Its title and buttons stay the frame's; the player shows the tab.
 */
export const FrameMedia = Schema.Struct({
	/** The frame's own name for itself, apart from every other frame's of the page. */
	frame: Schema.String.check(Schema.isMaxLength(64)),
	/**
	 * A media element that played with sound whose media lasts longer than 5 seconds, or has no end (a
	 * stream), as Chrome's media session counts one: a notification's chime does not, nor a muted clip.
	 */
	lasting: Schema.Boolean,
	pictureInPicture: Schema.Boolean,
})
export type FrameMedia = typeof FrameMedia.Type
