/**
 * The sidebar's media player and Picture in Picture's back-to-tab button, from inside a tab's page: what
 * Electron's tab preload (`media-preload.ts`) did, as a script each engine runs in the page's own world
 * before the page's scripts (`webkit/Pages.swift`, and Chromium's `Page.addScriptToEvaluateOnNewDocument`). It tells the shell what the page is playing, from its Media
 * Session, and runs the player's buttons through the handlers the page gave the session, or, for play and
 * pause without one, on the media elements it has seen play.
 *
 * Every frame runs it. Only the main frame reports Media Session metadata; a frame inside the page says only
 * whether it plays something a player is for and whether its video is in Picture in Picture (`frameMedia`),
 * and any frame says that its video went back to its tab. WebKit's side drops a `media` report from any
 * other frame and a `frameMedia` one from the main frame; Chromium's binding does not say which frame
 * called it, so there a frame's script could say either. The shell decodes both as any page's word.
 *
 * BOUNDARY: the report crosses to the shell as the page shaped it, and a page can call the handler
 * itself: the shell decodes it with `MediaReport` from `@bark/protocol`.
 */

/** What the page tells the shell: `media` with a report, `frameMedia` from a frame inside it, or `backToTab`. */
type Post = (channel: "media" | "frameMedia" | "backToTab", payload?: unknown) => void

/** Each engine installs this function by source at document start. Keep it self-contained. */
export const installMedia = () => (post: Post) => {
	/**
	 * Calls the listener when a video leaves Picture in Picture through the player's back-to-tab button.
	 * The page hears no difference between the buttons, so it is told by what they leave behind: closing
	 * the player pauses its video, going back to the tab leaves it playing. A video taken out by a script
	 * (the shell's, or the page's own), or replaced in the player by another, did not go back.
	 */
	let exitAsked = Number.NEGATIVE_INFINITY
	const exit = Document.prototype.exitPictureInPicture
	if (exit !== undefined)
		Document.prototype.exitPictureInPicture = function (this: Document) {
			exitAsked = performance.now()
			return exit.call(this)
		}
	const going = (video: HTMLVideoElement) => !video.paused && !video.ended
	document.addEventListener(
		"leavepictureinpicture",
		(event) => {
			const video = event.target
			if (!(video instanceof HTMLVideoElement) || !going(video)) return
			if (performance.now() - exitAsked < 1000) return
			// The close button's pause reaches the page after it leaves.
			setTimeout(() => {
				if (!going(video) || !video.isConnected || document.pictureInPictureElement) return
				post("backToTab")
			}, 250)
		},
		true,
	)

	/**
	 * Media a player is for, as Chrome's media session counts it: longer than 5 s (`FrameMedia.lasting`), or
	 * with no end, as a stream, and heard: a muted clip looping in a page's header is not one. A chat's chime
	 * is shorter; media not loaded yet says when its length comes. Once heard, it stays one while paused.
	 */
	const heardLasting = new WeakSet<HTMLMediaElement>()
	const lasting = (element: HTMLMediaElement) => {
		if (element.duration > 5 && !element.paused && !element.muted && element.volume > 0)
			heardLasting.add(element)
		return heardLasting.has(element)
	}
	const inPictureInPicture = () => document.pictureInPictureElement != null
	/**
	 * Lets go of elements past 16, so a page's sound effects aren't held: those that are no lasting media
	 * first, oldest first, so a song still playing stays past the chimes played after it.
	 */
	const trim = (
		elements: Set<HTMLMediaElement>,
		newest: HTMLMediaElement,
		drop: (element: HTMLMediaElement) => void,
	) => {
		while (elements.size > 16) {
			const known = [...elements]
			const oldest = known.find((element) => element !== newest && !lasting(element)) ?? known[0]
			if (oldest === undefined) return
			drop(oldest)
		}
	}

	/**
	 * Pause and play reach the frames inside the page by message, a frame of another site too: each frame
	 * pauses what of its media sounds, or plays again what it paused, passes the word on to its own frames,
	 * and answers whether any of them did something. A frame that has not answered in `RELAY_MS` did
	 * nothing. Only frames that run this script hear it: on Chromium, a frame of another site in a process
	 * of its own does not, and has no player either (`docs/media.md`).
	 */
	const RELAY = "bark:media-relay"
	const RELAY_MS = 500
	/** A message of the relay, as `relay` and the frames send it, or `null` for any other message. */
	const relayed = (data: unknown) =>
		typeof data === "object" && data !== null && RELAY in data && "ask" in data
			? {
					kind: data[RELAY],
					ask: data.ask,
					action: "action" in data ? data.action : undefined,
					did: "did" in data ? data.did : undefined,
				}
			: null
	const relay = (action: "pause" | "play"): Promise<boolean> => {
		const children: Array<Window> = []
		for (let index = 0; index < (window.frames?.length ?? 0); index++) {
			const child = window.frames[index]
			if (child !== undefined) children.push(child)
		}
		if (children.length === 0) return Promise.resolve(false)
		const ask = Math.random().toString(36).slice(2)
		return new Promise((resolve) => {
			let waiting = children.length
			let any = false
			const done = () => {
				window.removeEventListener("message", hear)
				clearTimeout(timer)
				resolve(any)
			}
			const hear = (event: MessageEvent) => {
				const message = relayed(event.data)
				if (message?.kind !== "answer" || message.ask !== ask) return
				any ||= message.did === true
				waiting -= 1
				if (waiting === 0) done()
			}
			window.addEventListener("message", hear)
			const timer = setTimeout(done, RELAY_MS)
			for (const child of children) child.postMessage({ [RELAY]: "ask", ask, action }, "*")
		})
	}
	/** Playing and heard: a muted clip looping in a page's header is neither paused nor resumed. */
	const sounding = (element: HTMLMediaElement) =>
		!element.paused && !element.ended && !element.muted && element.volume > 0

	// A frame inside the page says only whether it plays something a player is for, and whether its video is
	// in Picture in Picture: a player embedded from another site has its tab's card, with the tab's title.
	// Each frame says it under a name of its own, so two frames' reports stand apart, and takes it back as its
	// document goes.
	if (window !== window.top) {
		const frame = Math.random().toString(36).slice(2) + performance.now().toString(36)
		/** The media elements of the frame that played, oldest first, a few at most (`trim`). */
		const played = new Set<HTMLMediaElement>()
		let wasLasting = false
		let floating = false
		const say = () => post("frameMedia", { frame, lasting: wasLasting, pictureInPicture: floating })
		const tell = () => {
			// Each is weighed, so every one heard is marked so (`lasting`), not only those up to the first.
			const lastingNow = [...played].map(lasting).includes(true)
			const floatingNow = inPictureInPicture()
			if (lastingNow === wasLasting && floatingNow === floating) return
			wasLasting = lastingNow
			floating = floatingNow
			say()
		}
		const FRAME_EVENTS = ["play", "durationchange", "volumechange"]
		const drop = (element: HTMLMediaElement) => {
			played.delete(element)
			for (const type of FRAME_EVENTS) element.removeEventListener(type, tell)
			element.removeEventListener("emptied", frameEmptied)
		}
		/** Its media unloaded: what it loads next is weighed afresh, as in the page (`emptied`). */
		function frameEmptied(this: HTMLMediaElement) {
			drop(this)
			heardLasting.delete(this)
			tell()
		}
		const keep = (element: HTMLMediaElement) => {
			if (played.delete(element)) return void played.add(element)
			played.add(element)
			for (const type of FRAME_EVENTS) element.addEventListener(type, tell)
			element.addEventListener("emptied", frameEmptied)
			trim(played, element, drop)
		}
		document.addEventListener(
			"play",
			(event) => {
				if (event.target instanceof HTMLMediaElement) keep(event.target)
				tell()
			},
			true,
		)
		const playFrame = HTMLMediaElement.prototype.play
		HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
			keep(this)
			const playing = playFrame.call(this)
			// An element out of the document (`new Audio()`) says nothing to the document's listener.
			queueMicrotask(tell)
			return playing
		}
		for (const type of ["enterpictureinpicture", "leavepictureinpicture"])
			document.addEventListener(type, tell, true)
		/** What the player's pause paused in the frame, for its play to play again. */
		let pausedHere: Array<HTMLMediaElement> = []
		// The player's pause and play, from the frame above (`relay`).
		window.addEventListener("message", (event) => {
			const message = relayed(event.data)
			if (event.source !== window.parent || message?.kind !== "ask") return
			const { ask, action } = message
			if (action !== "pause" && action !== "play") return
			let did = false
			if (action === "pause") {
				pausedHere = [...played].filter(sounding)
				for (const element of pausedHere) element.pause()
				did = pausedHere.length > 0
			} else {
				const kept = pausedHere.filter((element) => element.paused)
				pausedHere = []
				for (const element of kept) void element.play().catch(() => undefined)
				did = kept.length > 0
			}
			void relay(action).then((deeper) =>
				window.parent.postMessage({ [RELAY]: "answer", ask, did: did || deeper }, "*"),
			)
		})
		// The frame's document goes (it navigates, or the page takes the frame away): its report goes with it.
		window.addEventListener("pagehide", () => {
			if (!wasLasting && !floating) return
			wasLasting = false
			floating = false
			say()
		})
		return
	}
	// Where the player's pause and play scripts (`media.ts`) find the frames. It cannot be replaced.
	Object.defineProperty(window, Symbol.for("bark.frames"), { value: relay })
	const session = navigator.mediaSession
	if (session === undefined) return
	const handlers = new Map<string, MediaSessionActionHandler>()
	/** The media elements that played last, in the page or not (`new Audio()`), oldest first. */
	const elements = new Set<HTMLMediaElement>()
	/** What the player's pause paused, for its play to play again. */
	let paused: Array<HTMLMediaElement> = []
	let queued = false

	const largest = (artwork: ReadonlyArray<MediaImage>) => {
		const area = (image: MediaImage) =>
			Math.max(
				0,
				...(image.sizes ?? "").split(/\s+/).map((size) => {
					const [width, height] = size.toLowerCase().split("x").map(Number)
					return (width ?? 0) * (height ?? 0) || 0
				}),
			)
		return [...artwork].sort((a, b) => area(b) - area(a))[0]?.src ?? null
	}

	/** What the page last gave `setPositionState`, and when, or `null` when it gave nothing or cleared it. */
	let positionState: { position: number; duration: number; rate: number; at: number } | null = null
	/** The element the player shows: the last to play that is playing, or the last to play. */
	const current = () => {
		const known = [...elements]
		return known.findLast(sounding) ?? known.at(-1)
	}
	const finite = (value: number) => (Number.isFinite(value) && value > 0 ? value : null)
	const timing = () => {
		if (positionState !== null) {
			const { position, duration, rate, at } = positionState
			const moved = session.playbackState === "paused" ? 0 : ((performance.now() - at) / 1000) * rate
			return { position: Math.max(0, position + moved), duration: finite(duration), rate }
		}
		const element = current()
		if (element === undefined) return { position: 0, duration: null, rate: 1 }
		const time = Number.isFinite(element.currentTime) ? element.currentTime : 0
		return { position: time, duration: finite(element.duration), rate: element.playbackRate || 1 }
	}

	const read = () => {
		const metadata = session.metadata
		const known = [...elements]
		return {
			...timing(),
			video: current() instanceof HTMLVideoElement,
			// Each is weighed, so every one heard is marked so (`lasting`), not only those up to the first.
			lasting: known.map(lasting).includes(true) || metadata != null,
			pictureInPicture: inPictureInPicture(),
			title: metadata?.title ?? "",
			artist: metadata?.artist ?? "",
			album: metadata?.album ?? "",
			artwork: metadata ? largest(metadata.artwork) : null,
			playing: known.length > 0 ? known.some(sounding) : session.playbackState === "playing",
			canPlay: handlers.has("play"),
			canPause: handlers.has("pause"),
			canPrevious: handlers.has("previoustrack"),
			canNext: handlers.has("nexttrack"),
		}
	}

	/** Reports once whatever else the page is changing now has changed too. */
	const changed = () => {
		if (queued) return
		queued = true
		queueMicrotask(() => {
			queued = false
			post("media", read())
		})
	}

	// Where it is and how long it runs change with these; `timeupdate` is not one, as the player counts on.
	const EVENTS = [
		"play",
		"pause",
		"ended",
		"seeked",
		"ratechange",
		"durationchange",
		"loadedmetadata",
		"volumechange",
	]
	const forget = (element: HTMLMediaElement) => {
		elements.delete(element)
		for (const type of EVENTS) element.removeEventListener(type, changed)
		element.removeEventListener("emptied", emptied)
	}
	/** An element whose media is unloaded holds nothing to play again; it comes back if it plays. */
	function emptied(this: HTMLMediaElement) {
		forget(this)
		// What it loads next (a chime after a song) is weighed afresh.
		heardLasting.delete(this)
		changed()
	}
	/** Keeps the element, last, and lets go of others past a few (`trim`). */
	const heard = (element: HTMLMediaElement) => {
		if (elements.delete(element)) return void elements.add(element)
		elements.add(element)
		for (const type of EVENTS) element.addEventListener(type, changed)
		element.addEventListener("emptied", emptied)
		trim(elements, element, forget)
	}
	// Media events don't bubble, but a capturing listener on the document hears those in it.
	document.addEventListener(
		"play",
		(event) => {
			if (event.target instanceof HTMLMediaElement) heard(event.target)
			changed()
		},
		true,
	)

	const play = HTMLMediaElement.prototype.play
	HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
		heard(this)
		return play.call(this)
	}
	for (const type of ["enterpictureinpicture", "leavepictureinpicture"])
		document.addEventListener(type, changed, true)

	const prototype = MediaSession.prototype
	const setActionHandler = prototype.setActionHandler
	prototype.setActionHandler = function (
		this: MediaSession,
		action: MediaSessionAction,
		handler: MediaSessionActionHandler | null,
	) {
		const result = setActionHandler.call(this, action, handler)
		if (this === session) {
			// The API takes `undefined` as `null`, to clear the handler.
			if (handler == null) handlers.delete(action)
			else handlers.set(action, handler)
			changed()
		}
		return result
	}
	const setPositionState = prototype.setPositionState
	if (setPositionState !== undefined)
		prototype.setPositionState = function (this: MediaSession, state?: MediaPositionState) {
			const result = setPositionState.call(this, state)
			if (this === session) {
				positionState =
					state?.duration === undefined
						? null
						: {
								position: state.position ?? 0,
								duration: state.duration,
								rate: state.playbackRate ?? 1,
								at: performance.now(),
							}
				changed()
			}
			return result
		}
	for (const name of ["metadata", "playbackState"] as const) {
		const property = Object.getOwnPropertyDescriptor(prototype, name)
		const set = property?.set
		if (property === undefined || set === undefined) continue
		Object.defineProperty(prototype, name, {
			...property,
			set(this: MediaSession, value: unknown) {
				set.call(this, value)
				if (this === session) changed()
			},
		})
	}

	/** Runs one of the player's buttons: the page's handler, or play and pause on its media elements. */
	const act = (action: unknown) => {
		if (action !== "play" && action !== "pause" && action !== "previoustrack" && action !== "nexttrack")
			return
		const handler = handlers.get(action)
		if (handler !== undefined) return void handler({ action })
		if (action === "pause") {
			paused = [...elements].filter(sounding)
			for (const element of paused) element.pause()
		}
		if (action === "play") {
			const last = [...elements].at(-1)
			const chosen = paused.length > 0 ? paused : last === undefined ? [] : [last]
			paused = []
			for (const element of chosen) void element.play().catch(() => undefined)
		}
	}
	/** Seeks to `to` seconds in: through the page's `seekto` handler, or on the element the player shows. */
	const seek = (to: unknown) => {
		if (typeof to !== "number" || !Number.isFinite(to) || to < 0) return
		const handler = handlers.get("seekto")
		if (handler !== undefined) return void handler({ action: "seekto", seekTime: to })
		const element = current()
		if (element !== undefined) element.currentTime = to
	}
	// Where `mediaAction` and `mediaSeek` in `webkit/Pages.swift` find them. They cannot be replaced, and calling
	// them acts only on this page.
	Object.defineProperty(window, Symbol.for("bark.mediaAction"), { value: act })
	Object.defineProperty(window, Symbol.for("bark.mediaSeek"), { value: seek })
}
