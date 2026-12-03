/**
 * The tabs' preload, for the sidebar's media player: it tells the shell what the page is playing, from
 * its Media Session, and runs the player's buttons through the handlers the page gave the session, or,
 * for play and pause without one, on the media elements it has seen play. It
 * runs sandboxed in each tab's main frame, bundled to one CommonJS file, and imports only `electron` and
 * the channels' names.
 *
 * The page's session lives in the page's own world, so `watchMedia` runs there, before the page's
 * scripts: it wraps the session's setters to hear the metadata, the playback state and the action
 * handlers as the page sets them, and hands this world a way to read them and call the handlers.
 *
 * BOUNDARY: the report crosses to the shell as the page shaped it; the shell decodes it with
 * `MediaReport` from `@bark/protocol`.
 */
import { Channel } from "@bark/protocol/channels"
import { contextBridge, ipcRenderer } from "electron"

/** The player's buttons, as the Media Session names their actions. */
type SessionAction = "play" | "pause" | "previoustrack" | "nexttrack"

interface Report {
	readonly title: string
	readonly artist: string
	readonly album: string
	readonly artwork: string | null
	readonly playing: boolean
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

	const read = (): Report => {
		const metadata = session.metadata
		const known = [...elements]
		const playing =
			known.length > 0
				? known.some((element) => !element.paused && !element.ended)
				: session.playbackState === "playing"
		return {
			title: metadata?.title ?? "",
			artist: metadata?.artist ?? "",
			album: metadata?.album ?? "",
			artwork: metadata === null ? null : largest(metadata.artwork),
			playing,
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

	/** Keeps the element, last, and lets go of the oldest past a few, so a page's sound effects aren't held. */
	const heard = (element: HTMLMediaElement) => {
		if (elements.delete(element)) return void elements.add(element)
		elements.add(element)
		for (const type of ["play", "pause", "ended", "emptied"]) element.addEventListener(type, changed)
		for (const oldest of elements) {
			if (elements.size <= 16) break
			elements.delete(oldest)
			for (const type of ["play", "pause", "ended", "emptied"])
				oldest.removeEventListener(type, changed)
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
		paused = [...elements].filter((element) => !element.paused && !element.ended)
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
		if (this === session) {
			if (handler === null) handlers.delete(action)
			else handlers.set(action, handler)
			changed()
		}
		return setActionHandler.call(this, action, handler)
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
			if (handler !== undefined) return handler({ action })
			if (action === "pause") pauseElements()
			if (action === "play") playElements()
		},
	}
}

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
