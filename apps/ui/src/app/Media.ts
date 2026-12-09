/**
 * The media players at the sidebar's foot (`App.ts`), as Arc's: one card for each tab off screen that is
 * playing, stacked, with its artwork and controls.
 */
import { type NowPlaying } from "@bark/protocol"
import { Icon } from "../Icon.ts"
import { AppMessage, type H } from "./def.ts"

const MediaButton = (
	h: H,
	glyph: Parameters<typeof Icon>[1],
	label: string,
	message: AppMessage,
	primary = false,
) =>
	h.button
		.class("media-button", primary && "primary")
		.attrs({ "aria-label": label, title: label })
		.on("click", message)
		.children(Icon(h, glyph))

/** Three bars that bounce on the artwork's corner while the tab plays. */
const MediaBars = (h: H) => h.span.class("media-bars").attr("aria-hidden", "true").children(h.i, h.i, h.i)

/**
 * One media player, as Arc's: what a tab off screen is playing, with its artwork, title and site, and its
 * controls. Clicking the artwork or the title goes to the tab; the close button, shown on hover, pauses it
 * and hides the player. `depth` is its place in the stack, 0 in front.
 */
const MediaPlayer = (h: H, media: NowPlaying, depth: number) => {
	const id = media.tabId
	const byline = media.artist === "" ? media.site : `${media.artist} · ${media.site}`
	return h.div
		.key(media.tabId)
		.class("media-player", media.playing && "playing", depth > 0 && "behind")
		.style({ "--depth": String(depth) })
		.attrs({ role: "group", "aria-label": media.title })
		.children(
			h.button
				.class("media-close")
				.attrs({ "aria-label": "Close Player", title: "Close Player" })
				.on("click", AppMessage.ClickedMediaClose({ id }))
				.children(Icon(h, "close")),
			h.button
				.class("media-open")
				.attr("title", `Go to ${media.title}`)
				.on("click", AppMessage.ClickedMediaPlayer({ id }))
				.children(
					h.span
						.class("media-artwork")
						.style({
							backgroundImage:
								media.artwork === null ? "none" : `url(${JSON.stringify(media.artwork)})`,
						})
						.children(media.artwork === null && Icon(h, "sound"), media.playing && MediaBars(h)),
					h.span
						.class("media-text")
						.children(
							h.span.class("media-title").children(media.title),
							h.span.class("media-byline").children(byline),
						),
				),
			h.div
				.class("media-controls")
				.children(
					MediaButton(
						h,
						"previous",
						"Previous Track",
						AppMessage.ClickedMediaPrevious({ id }),
					).disabled(!media.canPrevious),
					media.playing
						? MediaButton(h, "pause", "Pause", AppMessage.ClickedMediaPause({ id }), true)
						: MediaButton(h, "play", "Play", AppMessage.ClickedMediaPlay({ id }), true),
					MediaButton(h, "next", "Next Track", AppMessage.ClickedMediaNext({ id })).disabled(
						!media.canNext,
					),
					MediaButton(
						h,
						media.muted ? "muted" : "sound",
						media.muted ? "Unmute" : "Mute",
						AppMessage.ClickedMediaSound({ id }),
					),
				),
		)
}

/**
 * The media players at the sidebar's foot: one card per tab off screen with media, the front one on top
 * and the rest peeking out above it. Pointed at or focused, the stack fans out over the tabs so each can
 * be played, paused or gone to.
 */
export const MediaStack = (h: H, players: ReadonlyArray<NowPlaying>) =>
	h.div
		.class("media-stack", players.length > 1 && "stacked")
		.style({ "--count": String(players.length) })
		.attrs({
			role: "group",
			"aria-label": players.length > 1 ? `Now Playing, ${players.length} tabs` : "Now Playing",
		})
		.children(players.map((media, depth) => MediaPlayer(h, media, depth)))
