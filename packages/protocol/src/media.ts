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
})
export type MediaReport = typeof MediaReport.Type
