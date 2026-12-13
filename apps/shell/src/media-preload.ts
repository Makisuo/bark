/**
 * The tabs' preload. For the sidebar's media player, it tells the shell what the page is playing, from
 * its Media Session, and runs the player's buttons through the handlers the page gave the session, or,
 * for play and pause without one, on the media elements it has seen play. Every page of a profile's
 * session runs it, sandboxed, bundled to one CommonJS file. Only the main frame reports Media Session
 * metadata. All frames report activity that would be lost if the tab went to sleep, and the mouse's back
 * and forward buttons.
 *
 * The page's session lives in the page's own world, so `watchMedia` runs there, before the page's
 * scripts: it wraps the session's setters to hear the metadata, the playback state and the action
 * handlers as the page sets them, and hands this world a way to read them and call the handlers.
 *
 * BOUNDARY: the report crosses to the shell as the page shaped it; the shell decodes it with
 * `MediaReport` from `@bark/protocol`.
 */
import { Channel, type HistoryDirection } from "@bark/protocol/channels"
import { contextBridge, ipcRenderer } from "electron"

/** The player's buttons, as the Media Session names their actions. */
type SessionAction = "play" | "pause" | "previoustrack" | "nexttrack"

interface Report {
	readonly title: string
	readonly artist: string
	readonly album: string
	readonly artwork: string | null
	readonly playing: boolean
	readonly canPlay: boolean
	readonly canPause: boolean
	readonly canPrevious: boolean
	readonly canNext: boolean
}

interface Watcher {
	readonly listen: (listener: (report: Report) => void) => void
	readonly act: (action: SessionAction) => void
}

/**
 * Runs in the page's world. Electron sends it there as its source, so it refers to nothing outside
 * itself. It reports only once the page does something with media, so a page without any never hears
 * from it.
 */
const watchMedia = (): Watcher | null => {
	// A frame inside the page reports nothing the shell would use: it hears the main frame only.
	if (window !== window.top) return null
	const session = navigator.mediaSession
	if (session === undefined) return null
	const handlers = new Map<string, MediaSessionActionHandler>()
	/** The media elements that played last, in the page or not (`new Audio()`), oldest first. */
	const elements = new Set<HTMLMediaElement>()
	/** What the player's pause paused, for its play to play again. */
	let paused: Array<HTMLMediaElement> = []
	const listeners: Array<(report: Report) => void> = []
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
		return artwork.toSorted((a, b) => area(b) - area(a))[0]?.src ?? null
	}

	/** Playing and heard: a muted clip looping in a page's header is neither paused nor resumed. */
	const sounding = (element: HTMLMediaElement) =>
		!element.paused && !element.ended && !element.muted && element.volume > 0

	const read = (): Report => {
		const metadata = session.metadata
		const known = [...elements]
		const playing = known.length > 0 ? known.some(sounding) : session.playbackState === "playing"
		return {
			title: metadata?.title ?? "",
			artist: metadata?.artist ?? "",
			album: metadata?.album ?? "",
			artwork: metadata === null ? null : largest(metadata.artwork),
			playing,
			canPlay: handlers.has("play"),
			canPause: handlers.has("pause"),
			canPrevious: handlers.has("previoustrack"),
			canNext: handlers.has("nexttrack"),
		}
	}

	/** Reports once whatever else the page is changing now has changed too. */
	const changed = () => {
		if (queued || listeners.length === 0) return
		queued = true
		queueMicrotask(() => {
			queued = false
			const report = read()
			for (const listener of listeners) listener(report)
		})
	}

	const EVENTS = ["play", "pause", "ended"]
	const forget = (element: HTMLMediaElement) => {
		elements.delete(element)
		for (const type of EVENTS) element.removeEventListener(type, changed)
		element.removeEventListener("emptied", emptied)
	}
	/** An element whose media is unloaded holds nothing to play again; it comes back if it plays. */
	function emptied(this: HTMLMediaElement) {
		forget(this)
		changed()
	}
	/** Keeps the element, last, and lets go of the oldest past a few, so a page's sound effects aren't held. */
	const heard = (element: HTMLMediaElement) => {
		if (elements.delete(element)) return void elements.add(element)
		elements.add(element)
		for (const type of EVENTS) element.addEventListener(type, changed)
		element.addEventListener("emptied", emptied)
		for (const oldest of elements) {
			if (elements.size <= 16) break
			forget(oldest)
		}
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

	/** Play and pause for a page that gave its session no handler for them: on its media elements. */
	const pauseElements = () => {
		paused = [...elements].filter(sounding)
		for (const element of paused) element.pause()
	}
	const playElements = () => {
		const last = [...elements].at(-1)
		const chosen = paused.length > 0 ? paused : last === undefined ? [] : [last]
		paused = []
		for (const element of chosen) void element.play().catch(() => undefined)
	}
	const play = HTMLMediaElement.prototype.play
	HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
		heard(this)
		return play.call(this)
	}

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

	return {
		listen: (listener) => {
			listeners.push(listener)
		},
		act: (action) => {
			const handler = handlers.get(action)
			if (handler !== undefined) {
				// What the page's handler returns is its own, and may not cross back to this world.
				void handler({ action })
				return
			}
			if (action === "pause") pauseElements()
			if (action === "play") playElements()
		},
	}
}

/**
 * Runs in the page's world of every frame, as `watchMedia` does, and calls the listener when a video
 * leaves Picture in Picture through the player's back-to-tab button. The page hears no difference between
 * the buttons, so it is told by what they leave behind: closing the player pauses its video, going back
 * to the tab leaves it playing. A video taken out by a script (the shell's, or the page's own), or
 * replaced in the player by another, did not go back.
 */
const watchBackToTab = (): ((listener: () => void) => void) => {
	const listeners: Array<() => void> = []
	/** When a script last asked to leave Picture in Picture; the video leaves a moment later. */
	let exitAsked = Number.NEGATIVE_INFINITY
	const exit = Document.prototype.exitPictureInPicture
	Document.prototype.exitPictureInPicture = function (this: Document) {
		exitAsked = performance.now()
		return exit.call(this)
	}
	const playing = (video: HTMLVideoElement) => !video.paused && !video.ended
	document.addEventListener(
		"leavepictureinpicture",
		(event) => {
			const video = event.target
			if (!(video instanceof HTMLVideoElement) || !playing(video)) return
			if (performance.now() - exitAsked < 1000) return
			// The close button's pause reaches the page after it leaves.
			setTimeout(() => {
				if (!playing(video) || !video.isConnected || document.pictureInPictureElement !== null) return
				for (const listener of listeners) listener()
			}, 250)
		},
		true,
	)
	return (listener) => {
		listeners.push(listener)
	}
}

// SAFETY: `watchBackToTab` returns a function; Electron proxies it across, and the listener back.
const listenBackToTab = contextBridge.executeInMainWorld({ func: watchBackToTab }) as (
	listener: () => void,
) => void
listenBackToTab(() => ipcRenderer.send(Channel.backToTab))

/** The shell's names for the player's buttons (`MediaAction`), and the session's. */
const ACTIONS = new Map<unknown, SessionAction>([
	["Play", "play"],
	["Pause", "pause"],
	["PreviousTrack", "previoustrack"],
	["NextTrack", "nexttrack"],
])

// SAFETY: `watchMedia` returns a `Watcher` or `null`; Electron copies it across, its functions proxied.
const watcher = contextBridge.executeInMainWorld({ func: watchMedia }) as Watcher | null

if (watcher !== null) {
	watcher.listen((report) => ipcRenderer.send(Channel.media, report))
	ipcRenderer.on(Channel.mediaAction, (_event, action: unknown) => {
		const named = ACTIONS.get(action)
		if (named !== undefined) watcher.act(named)
	})
}

/**
 * A muted call can have no player at all. Observe streams in the page's world, where the requests
 * originate. A stream becomes inactive even when the site stops its tracks itself. Keep the original
 * promises and never hold the streams open just to observe them.
 */
const watchCapture = () => {
	const listeners: Array<(active: boolean) => void> = []
	let captures = 0
	const started = (stream: MediaStream) => {
		if (!stream.active) return
		if (++captures === 1) for (const listener of listeners) listener(true)
		stream.addEventListener(
			"inactive",
			() => {
				if (--captures === 0) for (const listener of listeners) listener(false)
			},
			{ once: true },
		)
	}
	if (navigator.mediaDevices) {
		const prototype = MediaDevices.prototype
		for (const name of ["getUserMedia", "getDisplayMedia"] as const) {
			const request = prototype[name]
			if (!request) continue
			prototype[name] = function (this: MediaDevices, options?: MediaStreamConstraints) {
				const result = request.call(this, options)
				void result.then(started, () => undefined)
				return result
			}
		}
	}
	return (listener: (active: boolean) => void) => {
		listeners.push(listener)
	}
}

// Each frame reports only changes. Treat a trusted edit as potentially unsaved until the document
// goes away. An SPA may save without navigating, but guessing that it did risks losing a draft.
let edited = false
let capturing = false
let pictured = false
let floatingDocument = false
let inUse = false
const reportActivity = () => {
	const next = edited || capturing || pictured || floatingDocument
	if (next === inUse) return
	inUse = next
	ipcRenderer.send(Channel.frameInUse, next)
}
// A document restored from the back-forward cache keeps its original preload and its edits.
window.addEventListener("pageshow", (event) => {
	if (event.persisted && inUse) ipcRenderer.send(Channel.frameInUse, true)
})
const edit = (event: Event) => {
	if (!event.isTrusted || edited) return
	edited = true
	reportActivity()
}
document.addEventListener("input", edit, true)
document.addEventListener("change", edit, true)
document.addEventListener(
	"enterpictureinpicture",
	() => {
		pictured = true
		reportActivity()
	},
	true,
)
document.addEventListener(
	"leavepictureinpicture",
	() => {
		pictured = false
		reportActivity()
	},
	true,
)
// A document PiP window can contain a meeting or other controls without any video element.
if ("documentPictureInPicture" in window && window.documentPictureInPicture instanceof EventTarget) {
	window.documentPictureInPicture.addEventListener("enter", (event) => {
		if (!event.isTrusted || !("window" in event)) return
		// SAFETY: the browser's DocumentPictureInPictureEvent carries a Window from another realm.
		const floating = event.window as Window
		floatingDocument = true
		reportActivity()
		floating.addEventListener(
			"pagehide",
			() => {
				floatingDocument = false
				reportActivity()
			},
			{ once: true },
		)
	})
}
// SAFETY: Electron proxies the subscription returned by watchCapture into this world.
const listenCapture = contextBridge.executeInMainWorld({ func: watchCapture }) as (
	listener: (active: boolean) => void,
) => void
listenCapture((active) => {
	capturing = active
	reportActivity()
})

/**
 * The mouse's back and forward buttons (`MouseEvent.button` 3 and 4), from whichever frame is under the
 * pointer. Chrome turns their release into going back or forward in its browser layer, which Electron
 * leaves out. As in Chrome, a page that cancels the release (a drawing app using the buttons itself) keeps
 * them: the check waits until the event has reached the page's listeners.
 */
const HISTORY_BUTTONS = new Map<number, HistoryDirection>([
	[3, "Back"],
	[4, "Forward"],
])
window.addEventListener(
	"mouseup",
	(event) => {
		const direction = HISTORY_BUTTONS.get(event.button)
		if (direction === undefined || !event.isTrusted) return
		setTimeout(() => {
			if (!event.defaultPrevented) ipcRenderer.send(Channel.historyButton, direction)
		})
	},
	true,
)
