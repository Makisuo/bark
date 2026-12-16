/**
 * Picture in Picture for a tab's video, as Arc does it: from the menu for the tab on screen, and on its
 * own when a tab playing a video is left for another. Chromium draws the floating player; the shell only
 * asks the page for it, in every frame, so a video embedded from another site (a YouTube player in an
 * article) is found too. Each script runs as if the user had clicked, which Picture in Picture requires.
 *
 * The sidebar's media player plays and pauses the same way, for a page whose Media Session has no handler
 * for it (`media-page.ts` calls the page's own when it has one).
 */
import { Effect } from "effect"
import type { Page } from "@bark/engine"

/** The page's largest video: a playing one before a paused one, and only one Picture in Picture allows. */
const LARGEST_VIDEO = `
	const area = (video) => video.clientWidth * video.clientHeight
	const videos = [...document.querySelectorAll("video")].filter(
		(video) => video.readyState > 0 && !video.disablePictureInPicture,
	)
	const playing = videos.filter((video) => !video.paused && !video.ended)
	const pick = (list) => list.toSorted((a, b) => area(b) - area(a))[0]
`

/** Leaves Picture in Picture when the frame is in it, or puts its largest video in it. */
const TOGGLE = `(() => {
	if (document.pictureInPictureElement) return document.exitPictureInPicture().then(() => "Exited", () => "None")
	${LARGEST_VIDEO}
	const video = pick(playing) ?? pick(videos)
	if (video === undefined) return "None"
	return video.requestPictureInPicture().then(() => "Entered", () => "None")
})()`

/**
 * Puts a video playing with sound in Picture in Picture, one big enough to be what is being watched: a
 * muted clip looping in a page's header is not.
 */
const AUTO = `(() => {
	if (document.pictureInPictureElement) return "None"
	${LARGEST_VIDEO}
	const video = pick(playing.filter((each) => !each.muted && each.clientWidth >= 200 && each.clientHeight >= 120))
	if (video === undefined) return "None"
	return video.requestPictureInPicture().then(() => "Entered", () => "None")
})()`

const EXIT = `(() => {
	if (!document.pictureInPictureElement) return "None"
	return document.exitPictureInPicture().then(() => "Exited", () => "None")
})()`

/** Leaves the page's own full screen, as Escape does. */
const EXIT_FULL_SCREEN = `(() => {
	if (!document.fullscreenElement) return "None"
	return document.exitFullscreen().then(() => "Exited", () => "None")
})()`

/** The frames inside the page, asked to pause or play by the page's media script (`relay` in `media-page.ts`). */
const RELAY = `(action) => {
	const relay = window[Symbol.for("bark.frames")]
	return typeof relay === "function" ? relay(action).then((did) => did === true, () => false) : Promise.resolve(false)
}`

/**
 * Pauses every media element playing in the page, and in the frames inside it, and keeps them to play
 * again: the player's pause, for a page that gave its Media Session no handler for it, and Pause All
 * Media's. Says "Paused" when any was.
 */
const PAUSE = `(async () => {
	const playing = [...document.querySelectorAll("video, audio")].filter(
		(media) => !media.paused && !media.ended && !media.muted && media.volume > 0,
	)
	window[Symbol.for("bark.paused")] = playing
	for (const media of playing) media.pause()
	const inFrames = await (${RELAY})("pause")
	return playing.length > 0 || inFrames ? "Paused" : "None"
})()`

/** Plays what `PAUSE` paused in the page and in its frames. */
const PLAY = `(async () => {
	const kept = (window[Symbol.for("bark.paused")] ?? []).filter((media) => media.isConnected && media.paused)
	window[Symbol.for("bark.paused")] = []
	const inFrames = await (${RELAY})("play")
	const played = await Promise.all(kept.map((media) => media.play())).then(() => kept.length > 0, () => false)
	return played || inFrames ? "Played" : "None"
})()`

/** The frame's largest media that has started and is paused: a guess, for a play nothing paused before. */
const PLAY_STARTED = `(() => {
	const area = (media) => media.clientWidth * media.clientHeight
	const started = [...document.querySelectorAll("video, audio")]
		.filter((media) => media.paused && media.currentTime > 0)
		.toSorted((a, b) => area(b) - area(a))
	if (started.length === 0) return "None"
	return started[0].play().then(() => "Played", () => "None")
})()`

/** Runs the script in each frame until one does something; a frame that refuses or is gone does nothing. */
const inFrames = (contents: Page, script: string) =>
	Effect.gen(function* () {
		for (const frame of contents.frames()) {
			// BOUNDARY: what the page's script gave back; only the outcomes the scripts name count.
			const result: unknown = yield* frame.run(script, true).pipe(Effect.orElseSucceed(() => "None"))
			if (result === "Entered") return "Entered" as const
			if (result === "Exited") return "Exited" as const
			if (result === "Paused") return "Paused" as const
			if (result === "Played") return "Played" as const
		}
		return "None" as const
	})

export const togglePictureInPicture = (contents: Page) => inFrames(contents, TOGGLE)

/** Picture in Picture for a tab being left, when it is playing a video with sound. */
export const autoPictureInPicture = (contents: Page) =>
	contents.isAudible() ? inFrames(contents, AUTO) : Effect.succeed("None" as const)

export const exitPictureInPicture = (contents: Page) => inFrames(contents, EXIT)

export const exitPageFullScreen = (contents: Page) => inFrames(contents, EXIT_FULL_SCREEN)

/**
 * Runs the script in each frame the engine gives (`Page.frames`: the main one), and says whether any did
 * something. The pause and play scripts reach the frames inside the page themselves (`RELAY`).
 */
const inEveryFrame = (contents: Page, script: string) =>
	Effect.gen(function* () {
		const results = yield* Effect.forEach(
			contents.frames(),
			(frame) =>
				// BOUNDARY: what the page's script gave back; only "None" means it did nothing.
				frame.run(script, true).pipe(Effect.orElseSucceed(() => "None")),
			{ concurrency: "unbounded" },
		)
		return results.some((result) => result !== "None")
	})

/**
 * The player's pause for a page that does not handle it, and Pause All Media's: its media elements making
 * sound, and those of the frames inside it that run the media script (`media-page.ts`).
 */
export const pauseMedia = (contents: Page) => inEveryFrame(contents, PAUSE)

/**
 * The player's play for a page that does not handle it: what `pauseMedia` paused, in every frame. With
 * `guess`, when it paused nothing, the largest media that had started, in the first frame that has one.
 */
export const playMedia = (contents: Page, guess: boolean) =>
	inEveryFrame(contents, PLAY).pipe(
		Effect.flatMap((played) =>
			played || !guess ? Effect.void : Effect.asVoid(inFrames(contents, PLAY_STARTED)),
		),
	)
