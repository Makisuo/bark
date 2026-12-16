/**
 * The media players at the sidebar's foot (`App.ts`), after Arc's: one card for each tab off screen that is
 * playing, stacked, with its artwork, where it is in its media, and its controls.
 *
 * Its own component, so the clock that moves the progress bar while something plays redraws the players
 * and nothing else. The shell sends where the media was when the page last said (`NowPlaying.position`);
 * the players count on from there.
 */
import { NowPlaying, ShellCommand, TabId } from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Clock, Effect, Schema, Stream } from "effect"
import { type Glyph, Icon } from "../Icon.ts"
import { send, SendShellCommand } from "../SendShellCommand.ts"

/** How far the skip buttons go, in seconds, for a page with no tracks to skip to. */
const SKIP_SECONDS = 10
/** How long a seek the player asked for is shown before the page says where it went, at most. */
const SEEK_HOLD_MS = 3000

const MediaMessage = UiSchema.TaggedEnum({
	Ticked: { now: Schema.Finite },
	ClickedPlayer: { id: TabId },
	ClickedPlay: { id: TabId },
	ClickedPause: { id: TabId },
	ClickedPrevious: { id: TabId },
	ClickedNext: { id: TabId },
	ClickedSkip: { id: TabId, by: Schema.Finite },
	Scrubbed: { id: TabId, percent: Schema.Finite },
	ClickedSound: { id: TabId },
	ClickedPictureInPicture: { id: TabId },
	ClickedClose: { id: TabId },
})
type MediaMessage = typeof MediaMessage.Type

const Seek = Schema.Struct({ id: TabId, position: Schema.Finite, at: Schema.Finite })

const MediaModel = Schema.Struct({
	/** The time of the last tick, in milliseconds since the epoch: `0` until the first. */
	now: Schema.Finite,
	/** The seek the player last asked for, shown until the page reports from after it. */
	seek: Schema.NullOr(Seek),
})
type MediaModel = typeof MediaModel.Type

const MediaProps = Schema.Struct({
	players: Schema.Array(NowPlaying),
	/** Whether the player offers Picture in Picture: Bark can float a video here, and the sidebar has room. */
	pictureInPicture: Schema.Boolean,
})

const MediaDef = Html.component({
	name: "MediaPlayers",
	props: MediaProps,
	model: MediaModel,
	message: MediaMessage,
})
type H = Component.Helper<typeof MediaDef>

/** Where the media is at `now`: where the page said, moved on at its rate while it plays. */
export const positionAt = (media: NowPlaying, now: number) => {
	const moved = media.playing && now > media.positionAt ? ((now - media.positionAt) / 1000) * media.rate : 0
	const position = Math.max(0, media.position + moved)
	return media.duration === null ? position : Math.min(position, media.duration)
}

/** Where the player shows the media: the seek it asked for until the page says where it went. */
const shownPosition = (media: NowPlaying, model: MediaModel) => {
	const { seek } = model
	if (
		seek !== null &&
		seek.id === media.tabId &&
		media.positionAt <= seek.at &&
		model.now - seek.at < SEEK_HOLD_MS
	)
		return seek.position
	return positionAt(media, model.now)
}

/** `1:05`, or `1:02:05` past an hour, as a player counts. */
export const clockTime = (seconds: number) => {
	const whole = Math.max(0, Math.floor(seconds))
	const pad = (value: number) => String(value).padStart(2, "0")
	const minutes = Math.floor(whole / 60)
	return minutes >= 60
		? `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(whole % 60)}`
		: `${minutes}:${pad(whole % 60)}`
}

/** `transport` skips, `primary` plays and pauses, `start` floats and `end` mutes: each has its place. */
const MediaButton = (
	h: H,
	glyph: Glyph,
	label: string,
	message: MediaMessage,
	role: "transport" | "primary" | "start" | "end" = "transport",
) =>
	h.button
		.class("media-button", role)
		.attr("aria-label", label)
		.on("click", message)
		.children(Icon(h, glyph))

/** Three bars that bounce on the artwork's corner while the tab plays. */
const MediaBars = (h: H) => h.span.class("media-bars").attr("aria-hidden", "true").children(h.i, h.i, h.i)

/**
 * The player's picture. The session's artwork fills the tile. Under it is the tab's icon at its own size,
 * on a blur of itself: an icon is a few pixels across and stretched over the tile it would smear, so it is
 * what shows for a page with no artwork, and for one whose artwork does not load. Rune is given the blur
 * and the artwork each as a picture.
 */
const MediaArtwork = (h: H, media: NowPlaying) =>
	h.span
		.class("media-artwork")
		.children(
			h.span
				.class("media-tile")
				.children(
					media.favicon !== null &&
						h.img.class("media-haze").attrs({ src: media.favicon, alt: "", draggable: "false" }),
					media.favicon === null
						? Icon(h, media.video ? "video" : "sound")
						: h.img
								.class("media-icon")
								.attrs({ src: media.favicon, alt: "", draggable: "false" }),
					media.artwork !== null &&
						h.img.class("media-art").attrs({ src: media.artwork, alt: "", draggable: "false" }),
				),
			media.playing && MediaBars(h),
		)

/**
 * Where it is: the time gone, a bar to drag, and the time left. A live stream says so; media whose length
 * is not known yet leaves the line empty.
 */
const MediaTimeline = (h: H, media: NowPlaying, model: MediaModel) => {
	const { duration } = media
	if (duration === null)
		return h.div
			.class("media-timeline")
			.children(media.playing && media.positionAt > 0 && h.span.class("media-live").children("Live"))
	const position = shownPosition(media, model)
	const percent = duration > 0 ? (position / duration) * 100 : 0
	return h.div.class("media-timeline").children(
		h.span.class("media-time").children(clockTime(position)),
		h.input
			.class("media-seek")
			.attrs({
				type: "range",
				min: "0",
				max: "100",
				step: "1",
				"aria-label": "Playback Position",
				"aria-valuetext": `${clockTime(position)} of ${clockTime(duration)}`,
			})
			.value(percent.toFixed(2))
			.on("input", ({ value }) => MediaMessage.Scrubbed({ id: media.tabId, percent: Number(value) })),
		h.span.class("media-time", "remaining").children(`-${clockTime(duration - position)}`),
	)
}

/**
 * One media player: the artwork and title, which go to the tab; where it is; and its controls. The track
 * buttons skip tracks where the page has them, and otherwise ten seconds back and forward. A video has
 * Picture in Picture at the row's start, and mute is at its end. The close button, shown on hover, pauses
 * it and hides the player. `depth` is its place in the stack, 0 in front.
 */
const MediaPlayer = (h: H, model: MediaModel, media: NowPlaying, depth: number) => {
	const id = media.tabId
	const byline = media.artist === "" ? media.site : `${media.artist} · ${media.site}`
	const seekable = media.duration !== null
	const skips = !media.canPrevious && !media.canNext && seekable
	return h.div
		.key(media.tabId)
		.class("media-player", media.playing && "playing", depth > 0 && "behind")
		.attrs({ role: "group", "aria-label": media.title })
		.children(
			h.div.class("media-head").children(
				h.button
					.class("media-open")
					.attr("aria-label", `Go to ${media.title}`)
					.on("click", MediaMessage.ClickedPlayer({ id }))
					.children(
						MediaArtwork(h, media),
						h.span
							.class("media-text")
							.children(
								h.span.class("media-title").children(media.title),
								h.span.class("media-byline").children(byline),
							),
					),
				h.button
					.class("media-close")
					.attr("aria-label", "Close Player")
					.on("click", MediaMessage.ClickedClose({ id }))
					.children(Icon(h, "close")),
			),
			MediaTimeline(h, media, model),
			h.div
				.class("media-controls")
				.children(
					h.props.pictureInPicture &&
						media.video &&
						MediaButton(
							h,
							"pip",
							"Picture in Picture",
							MediaMessage.ClickedPictureInPicture({ id }),
							"start",
						),
					skips
						? MediaButton(
								h,
								"skip-back",
								`Back ${SKIP_SECONDS} Seconds`,
								MediaMessage.ClickedSkip({ id, by: -SKIP_SECONDS }),
							)
						: MediaButton(
								h,
								"previous",
								"Previous Track",
								MediaMessage.ClickedPrevious({ id }),
							).disabled(!media.canPrevious),
					media.playing
						? MediaButton(h, "pause-solid", "Pause", MediaMessage.ClickedPause({ id }), "primary")
						: MediaButton(h, "play-solid", "Play", MediaMessage.ClickedPlay({ id }), "primary"),
					skips
						? MediaButton(
								h,
								"skip-forward",
								`Forward ${SKIP_SECONDS} Seconds`,
								MediaMessage.ClickedSkip({ id, by: SKIP_SECONDS }),
							)
						: MediaButton(h, "next", "Next Track", MediaMessage.ClickedNext({ id })).disabled(
								!media.canNext,
							),
					MediaButton(
						h,
						media.muted ? "muted" : "sound",
						media.muted ? "Unmute" : "Mute",
						MediaMessage.ClickedSound({ id }),
						"end",
					),
				),
		)
}

const control = (id: TabId, action: "Play" | "Pause" | "PreviousTrack" | "NextTrack") =>
	send(ShellCommand.cases.ControlMedia.make({ id, action }))

/**
 * The media players at the sidebar's foot: one card per tab off screen with media, the front one on top
 * and the rest peeking out above it. Pointed at or focused, the stack fans out over the tabs so each can
 * be played, paused or gone to.
 */
const MediaPlayersNoDeps = MediaDef.make({
	init: () => ({ now: 0, seek: null }),
	update: {
		Ticked: ($, { now }) => $.evolve({ now }),
		ClickedPlayer: ($, { id }) => $.run(send(ShellCommand.cases.SelectTab.make({ id }))),
		ClickedPlay: ($, { id }) => $.run(control(id, "Play")),
		ClickedPause: ($, { id }) => $.run(control(id, "Pause")),
		ClickedPrevious: ($, { id }) => $.run(control(id, "PreviousTrack")),
		ClickedNext: ($, { id }) => $.run(control(id, "NextTrack")),
		ClickedSkip: ($, { id, by }) => {
			const media = $.props.players.find((each) => each.tabId === id)
			if (media === undefined || media.duration === null) return $.model
			const position = Math.min(media.duration, Math.max(0, shownPosition(media, $.model) + by))
			return $.evolve({ seek: { id, position, at: $.model.now } }).run(
				send(ShellCommand.cases.SeekMedia.make({ id, position })),
			)
		},
		Scrubbed: ($, { id, percent }) => {
			const media = $.props.players.find((each) => each.tabId === id)
			if (media === undefined || media.duration === null) return $.model
			const position = (Math.min(100, Math.max(0, percent)) / 100) * media.duration
			return $.evolve({ seek: { id, position, at: $.model.now } }).run(
				send(ShellCommand.cases.SeekMedia.make({ id, position })),
			)
		},
		ClickedSound: ($, { id }) => $.run(send(ShellCommand.cases.ToggleTabMuted.make({ id }))),
		ClickedPictureInPicture: ($, { id }) =>
			$.run(send(ShellCommand.cases.PictureInPictureMedia.make({ id }))),
		ClickedClose: ($, { id }) => $.run(send(ShellCommand.cases.DismissMedia.make({ id }))),
	},
	// The clock runs only while a player's bar is moving.
	subscriptions: ({ props }) => [
		props.players.some((media) => media.playing && media.duration !== null) &&
			Subscription.make(
				"clock",
				Stream.tick("1 second").pipe(
					Stream.mapEffect(() => Clock.currentTimeMillis),
					Stream.map((now) => MediaMessage.Ticked({ now })),
				),
			),
	],
	view: (h, model) => {
		const { players } = h.props
		return h.div
			.class("media-stack", players.length > 1 && "stacked")
			.attrs({
				role: "group",
				"aria-label": players.length > 1 ? `Now Playing, ${players.length} tabs` : "Now Playing",
			})
			.children(players.map((media, depth) => MediaPlayer(h, model, media, depth)))
	},
})

export const MediaPlayers = MediaPlayersNoDeps.pipe(Component.provide(SendShellCommand.layer))
