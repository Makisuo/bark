import { runInNewContext } from "node:vm"
import { describe, expect, it } from "vitest"
import { sessionAction } from "./portable/media.ts"
import { installMedia } from "./media-page.ts"

type Listener = (event: { readonly target: unknown }) => void

/** The page's window, as the media script uses it: its events, its top, and the hooks it hangs on it. */
interface PageWindow {
	addEventListener: (type: string, listener: (event: MessageLike) => void) => void
	removeEventListener: (type: string, listener: (event: MessageLike) => void) => void
	postMessage?: (data: PostedMessage) => void
	/** Hands `event` to the window's message listeners: what the fixture's `postMessage` does. */
	dispatch?: (event: MessageLike) => void
	frames?: Array<PageWindow>
	parent?: PageWindow
	top?: unknown
	[hook: symbol]: unknown
}

/** A message one window posts another: here, what a page might forge to reach its frames' media. */
interface PostedMessage {
	readonly [field: string]: string | boolean
}

/** A message between windows, as the script reads one. */
interface MessageLike {
	readonly data?: unknown
	readonly source?: PageWindow
}

/** Puts `child` in a frame of `parent`: the parent posts to it a moment later, as `postMessage` does. */
const link = (parent: PageWindow, child: PageWindow) => {
	parent.frames = [child]
	child.parent = parent
	child.postMessage = (data) => void setTimeout(() => child.dispatch?.({ data, source: parent }), 0)
}

/**
 * A page with just enough of the DOM for the script: media elements, a Media Session and Picture in
 * Picture's events, running the same self-contained source WebKit injects. Timers run when `later` says.
 */
const page = (top = true) => {
	const posts: Array<readonly [string, unknown]> = []
	const documentListeners = new Map<string, Array<Listener>>()
	const timers: Array<() => void> = []
	let clock = 0
	const fire = (type: string, target: unknown) => {
		for (const listener of documentListeners.get(type) ?? []) listener({ target })
	}

	class HTMLMediaElement {
		paused = true
		ended = false
		muted = false
		volume = 1
		isConnected = true
		currentTime = 0
		duration = Number.NaN
		playbackRate = 1
		readonly listeners = new Map<string, Array<() => void>>()
		addEventListener(type: string, listener: () => void) {
			this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
		}
		removeEventListener(type: string, listener: () => void) {
			this.listeners.set(
				type,
				(this.listeners.get(type) ?? []).filter((each) => each !== listener),
			)
		}
		emit(type: string) {
			// An element in no document (`new Audio()`) tells only its own listeners.
			if (this.isConnected) fire(type, this)
			for (const listener of this.listeners.get(type) ?? []) listener.call(this)
		}
		play() {
			this.paused = false
			this.emit("play")
			return Promise.resolve()
		}
		pause() {
			this.paused = true
			this.emit("pause")
		}
	}
	class HTMLVideoElement extends HTMLMediaElement {}
	class MediaSession {
		#metadata: MediaMetadataInit | null = null
		#state = "none"
		get metadata() {
			return this.#metadata
		}
		set metadata(value: MediaMetadataInit | null) {
			this.#metadata = value
		}
		get playbackState() {
			return this.#state
		}
		set playbackState(value: string) {
			this.#state = value
		}
		setActionHandler(_action: MediaSessionAction, _handler: MediaSessionActionHandler | null) {}
		setPositionState(_state?: MediaPositionState) {}
	}
	let exits = 0
	class Document {
		pictureInPictureElement: HTMLMediaElement | null = null
		exitPictureInPicture() {
			exits++
			return Promise.resolve()
		}
		addEventListener(type: string, listener: Listener) {
			documentListeners.set(type, [...(documentListeners.get(type) ?? []), listener])
		}
	}
	const session = new MediaSession()
	const document = new Document()
	const windowListeners = new Map<string, Array<(event: MessageLike) => void>>()
	const window: PageWindow = {
		addEventListener: (type, listener) =>
			void windowListeners.set(type, [...(windowListeners.get(type) ?? []), listener]),
		removeEventListener: (type, listener) =>
			void windowListeners.set(
				type,
				(windowListeners.get(type) ?? []).filter((each) => each !== listener),
			),
		dispatch: (event: MessageLike) => {
			for (const listener of windowListeners.get("message") ?? []) listener(event)
		},
	}
	window.top = top ? window : {}
	runInNewContext(`(${installMedia.toString()})()(post)`, {
		window,
		document,
		Document,
		HTMLMediaElement,
		HTMLVideoElement,
		MediaSession,
		navigator: { mediaSession: session },
		performance: { now: () => clock },
		setTimeout: (run: () => void) => timers.push(run),
		clearTimeout: () => {},
		queueMicrotask,
		post: (channel: string, payload: unknown) => posts.push([channel, payload]),
	})
	const act = (action: string) => {
		const run = window[Symbol.for("bark.mediaAction")]
		if (typeof run === "function") run(action)
	}
	const seek = (to: unknown) => {
		const run = window[Symbol.for("bark.mediaSeek")]
		if (typeof run === "function") run(to)
	}
	const later = (ms = 0) => {
		clock += ms
		for (const run of timers.splice(0)) run()
	}
	return {
		posts,
		session,
		document,
		act,
		seek,
		later,
		fire,
		exits: () => exits,
		leave: () => {
			for (const listener of windowListeners.get("pagehide") ?? []) listener({})
		},
		/** How many listeners the script gave the window for `type`. */
		listening: (type: string) => windowListeners.get(type)?.length ?? 0,
		window,
		audio: () => new HTMLMediaElement(),
		video: () => new HTMLVideoElement(),
	}
}

/** Lets the script's queued report go. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe("The media page script", () => {
	it("reports the Media Session, and runs the player's buttons through the page's handlers", async () => {
		const { posts, session, act } = page()
		const heard: Array<string> = []
		session.metadata = {
			title: "Song",
			artist: "Band",
			album: "Record",
			artwork: [
				{ src: "https://art.example/small.png", sizes: "96x96" },
				{ src: "https://art.example/large.png", sizes: "512x512" },
			],
		}
		session.playbackState = "playing"
		session.setActionHandler("nexttrack", () => heard.push("next"))
		await settle()
		expect(posts).toEqual([
			[
				"media",
				{
					title: "Song",
					artist: "Band",
					album: "Record",
					artwork: "https://art.example/large.png",
					playing: true,
					canPlay: false,
					canPause: false,
					canPrevious: false,
					canNext: true,
					position: 0,
					duration: null,
					rate: 1,
					video: false,
					lasting: true,
					pictureInPicture: false,
				},
			],
		])
		act("nexttrack")
		act("rewind")
		expect(heard).toEqual(["next"])
	})

	it("pauses and plays again what sounds, without handlers, leaving a muted clip alone", async () => {
		const { posts, act, audio } = page()
		const song = audio()
		const clip = audio()
		clip.muted = true
		await song.play()
		await clip.play()
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { playing: true, title: "" }])
		act("pause")
		expect([song.paused, clip.paused]).toEqual([true, false])
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { playing: false }])
		act("play")
		expect(song.paused).toBe(false)
	})

	it("reports where the element is and how long it runs, and seeks it", async () => {
		const { posts, seek, video } = page()
		const film = video()
		film.currentTime = 12.5
		film.duration = 300
		film.playbackRate = 1.5
		await film.play()
		await settle()
		expect(posts.at(-1)).toMatchObject([
			"media",
			{ position: 12.5, duration: 300, rate: 1.5, video: true },
		])
		seek(90)
		seek(-4)
		seek("ten")
		expect(film.currentTime).toBe(90)
		film.duration = Number.POSITIVE_INFINITY
		film.emit("durationchange")
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { duration: null }])
	})

	it("counts on from the session's position state, and seeks through its seekto handler", async () => {
		const { posts, session, seek, later, audio } = page()
		const asked: Array<MediaSessionActionDetails> = []
		session.setActionHandler("seekto", (details) => asked.push(details))
		session.playbackState = "playing"
		later(1000)
		session.setPositionState({ position: 30, duration: 200, playbackRate: 2 })
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { position: 30, duration: 200, rate: 2 }])
		const song = audio()
		later(500)
		await song.play()
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { position: 31 }])
		seek(45)
		expect(asked).toEqual([{ action: "seekto", seekTime: 45 }])
		expect(song.currentTime).toBe(0)
	})

	// A chat's chime or a page's Web Audio makes sound, and no player.
	it("calls a chime no lasting media, and a song or a stream lasting", async () => {
		const { posts, audio } = page()
		const chime = audio()
		await chime.play()
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { lasting: false }])
		chime.duration = 1.2
		chime.emit("durationchange")
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { lasting: false }])
		const song = audio()
		song.duration = 180
		await song.play()
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { lasting: true }])
		const { posts: radio, audio: radioAudio } = page()
		const stream = radioAudio()
		stream.duration = Number.POSITIVE_INFINITY
		await stream.play()
		await settle()
		expect(radio.at(-1)).toMatchObject(["media", { lasting: true }])
	})

	it("says when its video is in Picture in Picture", async () => {
		const { posts, document, video, fire } = page()
		const film = video()
		film.duration = 600
		await film.play()
		document.pictureInPictureElement = film
		fire("enterpictureinpicture", film)
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { pictureInPicture: true }])
		document.pictureInPictureElement = null
		fire("leavepictureinpicture", film)
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { pictureInPicture: false }])
	})

	it("says of a frame inside the page only whether it plays a player's media, and floats it", async () => {
		const { posts, session, document, audio, video, fire, leave } = page(false)
		session.playbackState = "playing"
		session.metadata = { title: "Not the frame's to say" }
		await audio().play()
		await settle()
		expect(posts).toEqual([])
		const film = video()
		await film.play()
		film.duration = 240
		film.emit("durationchange")
		expect(posts).toEqual([
			["frameMedia", { frame: expect.any(String), lasting: true, pictureInPicture: false }],
		])
		document.pictureInPictureElement = film
		fire("enterpictureinpicture", film)
		expect(posts.at(-1)).toMatchObject(["frameMedia", { lasting: true, pictureInPicture: true }])
		// Nothing new: nothing said again.
		await film.play()
		await settle()
		expect(posts).toHaveLength(2)
		// The frame's document goes, and its report with it.
		leave()
		expect(posts.at(-1)).toMatchObject(["frameMedia", { lasting: false, pictureInPicture: false }])
	})

	it("hears a song a frame plays out of its document", async () => {
		const { posts, audio } = page(false)
		const song = audio()
		song.duration = 200
		song.isConnected = false
		await song.play()
		await settle()
		expect(posts).toEqual([
			["frameMedia", { frame: expect.any(String), lasting: true, pictureInPicture: false }],
		])
	})

	// A muted clip looping in a page's header is no player, and a chime beside it must not make one.
	it("calls a muted looping clip no lasting media until it is heard", async () => {
		const { posts, video } = page()
		const clip = video()
		clip.duration = 15
		clip.muted = true
		await clip.play()
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { lasting: false }])
		clip.muted = false
		clip.emit("volumechange")
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { lasting: true }])
		// Paused, it was heard: still a player.
		clip.pause()
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { lasting: true }])
	})

	it("keeps a song still playing a player past the chimes played after it", async () => {
		const { posts, audio } = page()
		const song = audio()
		song.duration = 180
		await song.play()
		for (let n = 0; n < 16; n++) {
			const chime = audio()
			chime.duration = 1
			chime.isConnected = false
			await chime.play()
			chime.pause()
		}
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { lasting: true, playing: true }])
	})

	// Fable's review of #89: the page asked its frames to pause and play by message, which any page could
	// forge to pause or play again a frame of another site, or learn whether it sounds. The shell runs the
	// pause in each frame itself (`media.ts`), where the page cannot reach.
	it("leaves a frame's media alone whatever the page above it posts, and gives the page no way to it", async () => {
		const article = page()
		const embed = page(false)
		link(article.window, embed.window)
		const film = embed.video()
		film.duration = 600
		await film.play()
		// No entry point on the page, and no ear for messages in the frame: nothing a page posts is heard.
		expect(article.window[Symbol.for("bark.frames")]).toBeUndefined()
		expect([article.listening("message"), embed.listening("message")]).toEqual([0, 0])
		embed.window.postMessage?.({ "bark:media-relay": "ask", ask: "forged", action: "pause" })
		await settle()
		expect(film.paused).toBe(false)
	})

	// Fable's review of #89: a frame weighed its media only up to the first lasting one, so a video heard
	// after a song was never marked heard, and the frame lost its player when the song unloaded.
	it("keeps a frame's heard video a player once the song before it unloads", async () => {
		const { posts, audio, video } = page(false)
		const song = audio()
		song.duration = 200
		await song.play()
		const clip = video()
		clip.duration = 60
		await clip.play()
		song.pause()
		clip.pause()
		song.emit("emptied")
		await settle()
		expect(posts.at(-1)).toMatchObject(["frameMedia", { lasting: true }])
	})

	it("keeps a heard video a player once the song before it unloads", async () => {
		const { posts, audio, video } = page()
		const song = audio()
		song.duration = 200
		await song.play()
		const clip = video()
		clip.duration = 60
		await clip.play()
		song.pause()
		clip.pause()
		song.emit("emptied")
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { lasting: true }])
	})

	it("weighs a frame's element afresh when it loads a chime after a song", async () => {
		const { posts, audio } = page(false)
		const sound = audio()
		sound.duration = 200
		await sound.play()
		await settle()
		expect(posts.at(-1)).toMatchObject(["frameMedia", { lasting: true }])
		sound.pause()
		sound.emit("emptied")
		await settle()
		expect(posts.at(-1)).toMatchObject(["frameMedia", { lasting: false }])
	})

	it("weighs an element afresh when it loads a chime after a song", async () => {
		const { posts, audio } = page()
		const sound = audio()
		sound.duration = 200
		await sound.play()
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { lasting: true }])
		sound.pause()
		sound.emit("emptied")
		sound.duration = 1.2
		await sound.play()
		await settle()
		expect(posts.at(-1)).toMatchObject(["media", { lasting: false }])
	})

	it("says a video went back to its tab only when it left Picture in Picture still playing", async () => {
		const { posts, document, video, fire, later } = page(false)
		const shown = video()
		await shown.play()
		fire("leavepictureinpicture", shown)
		later(250)
		expect(posts).toEqual([["backToTab", undefined]])
		// The close button pauses it.
		fire("leavepictureinpicture", shown)
		shown.pause()
		later(250)
		expect(posts).toHaveLength(1)
		// A script took it out.
		await shown.play()
		await document.exitPictureInPicture()
		fire("leavepictureinpicture", shown)
		later(250)
		expect(posts).toHaveLength(1)
	})
})

describe("sessionAction", () => {
	it("names each of the player's buttons as the Media Session does", () => {
		expect((["Play", "Pause", "PreviousTrack", "NextTrack"] as const).map(sessionAction)).toEqual([
			"play",
			"pause",
			"previoustrack",
			"nexttrack",
		])
	})
})
