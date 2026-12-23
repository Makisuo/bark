import { Channel } from "@bark/protocol/channels"
import type { CookieDetails } from "@bark/engine"
import { Effect, Match } from "effect"
import { appendFileSync, writeFileSync } from "node:fs"
import { cookieKey } from "../../content/cookies.ts"
import { IN_USE_PROBE } from "../activity-page.ts"
import { type Command, type Event, RequestFailed, type Transport } from "./transport.ts"

/** A download the memory host carries: what is to arrive of it, and where it was told to write it. */
interface Carried {
	readonly content: Buffer
	readonly resumable: boolean
	written: number
	path: string | undefined
	paused: boolean
}

/**
 * Deterministic peer of the portable host. No DOM, network, or native processes. Its downloads are real
 * files, of the bytes a test names, written as far as the test says.
 */
/** A script the shell runs in a page (`Request`'s `script`). */
type PageScript = Extract<Parameters<Transport["request"]>[0], { op: "script" }>

/** What a test's page answers to a script it never finishes: a page whose script hangs. */
export const NO_ANSWER = Symbol("no answer")

export const memoryEngine = () => {
	const commands: Command[] = []
	const messages = new Set<(command: Extract<Command, { op: "message" }>) => void>()
	const listeners = new Set<(event: Event) => void>()
	/** What a test hears of each command once the engine has taken it (`onCommand`). */
	const hearing = new Set<(command: Command) => void>()
	const live = new Set<number>()
	/** Each profile's cookies, as a native store would keep them. */
	const jars = new Map<string, Array<CookieDetails>>()
	let delayed = false
	let cookiesTake = 0
	/**
	 * What each page answers the shell's question of what it is in the middle of (`IN_USE_PROBE`), as a
	 * test sets it: names, `Silent` for a page that never answers, or `Fails` for one whose script fails. A page not set is in the middle of
	 * nothing.
	 */
	const inUse = new Map<number, ReadonlyArray<string> | "Silent" | "Fails">()
	/** The pages whose `beforeunload` asks to stay as they close, as a test sets them. */
	const asking = new Set<number>()
	/** The pages too busy to answer as they close, as a test sets them: their `beforeunload` never ends. */
	const busy = new Set<number>()
	/** The pages that ran their `unload` as they were let go (`dispose` with `unload`), in order. */
	const unloaded: Array<number> = []
	let leaves = 0
	/** Each "Leave site?" waiting for its answer, by serial, with the page it is of. */
	const leaving = new Map<number, number>()
	/** The scripts the shell ran in pages, in order: Picture in Picture's and the player's (`media.ts`). */
	const scripts: Array<PageScript> = []
	/** What a page's script gives back, where a test says; without one, the engine has no JavaScript. */
	let runScript: ((script: PageScript) => unknown) | undefined
	/** Base64 reply for full page capture. Thumbnail requests stay independent. */
	let screenshot: string | null = null
	let thumbnail: string | null = null
	const emit = (event: Event) => {
		for (const listener of listeners) listener(event)
	}
	const carried = new Map<number, Carried>()
	let lastDownload = 0
	/**
	 * A download starts: from `page`, as a link to a file in it does, or from none, as one the shell asked
	 * for. It is `content` long (its address, if not given), and waits to hear where it goes.
	 */
	const startDownload = (start: {
		readonly profile: string
		readonly url: string
		/** Where it was asked for, when a redirect brought it to `url`. */
		readonly original?: string
		/** Chrome's installer asked for it, for the Web Store's button. */
		readonly installer?: boolean
		readonly page?: number
		readonly name?: string
		readonly content?: string
		/** False for one whose server cannot pick up where a pause left it. */
		readonly resumable?: boolean
	}) => {
		const id = ++lastDownload
		const content = Buffer.from(start.content ?? start.url)
		carried.set(id, {
			content,
			resumable: start.resumable ?? true,
			written: 0,
			path: undefined,
			paused: false,
		})
		emit({
			_tag: "Download",
			id,
			profile: start.profile,
			page: start.page,
			url: start.url,
			original: start.original,
			installer: start.installer,
			name: start.name ?? (URL.parse(start.url)?.pathname.split("/").at(-1) || "download"),
			total: content.length,
		})
		return id
	}
	const endDownload = (id: number, state: "Cancelled" | "Interrupted", message?: string) => {
		if (carried.delete(id)) emit({ _tag: "DownloadDone", id, state, message })
	}
	/** What the shell says of a download, as the native host hears it. */
	const hearOfDownload = (command: Command) => {
		// A host starts it once it has read the command, never within it.
		if (command.op === "download")
			queueMicrotask(() => startDownload({ profile: command.profile, url: command.url }))
		if (command.op === "downloadCancel") endDownload(command.download, "Cancelled")
		if (command.op !== "downloadTo" && command.op !== "downloadPause" && command.op !== "downloadResume")
			return
		const download = carried.get(command.download)
		if (download === undefined) return
		if (command.op === "downloadTo") {
			download.path = command.path
			writeFileSync(command.path, "")
		} else if (command.op === "downloadResume") download.paused = false
		else if (download.resumable) download.paused = true
		else endDownload(command.download, "Interrupted", "The server cannot resume this download")
	}
	const transport: Transport = {
		name: "Memory",
		isolatedWorlds: false,
		asksToLeave: true,
		listen: (listener) => {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		send: (command) => {
			commands.push(command)
			if (command.op === "message") for (const receive of messages) receive(command)
			const { id } = command
			if (command.op === "create" || command.op === "createUi") {
				live.add(id)
				if (!delayed) emit({ _tag: "Ready", id })
			}
			if (command.op === "dispose") {
				if (command.unload === true && live.has(id)) unloaded.push(id)
				live.delete(id)
			}
			// A page asked to close goes at once, or asks to stay first; a host says each after the command.
			if (command.op === "tryClose" && live.has(id))
				queueMicrotask(() => {
					if (!live.has(id) || busy.has(id)) return
					if (!asking.has(id)) return emit({ _tag: "Close", id })
					leaves++
					leaving.set(leaves, id)
					emit({ _tag: "Leave", id, serial: leaves })
				})
			if (command.op === "leave" && leaving.get(command.serial) === id) {
				leaving.delete(command.serial)
				if (command.value && live.has(id)) queueMicrotask(() => emit({ _tag: "Close", id }))
			}
			hearOfDownload(command)
			if (command.op === "navigate" || command.op === "ui") {
				const url =
					command.op === "ui"
						? "bark-ui://app/index.html?" + new URLSearchParams(command.query)
						: command.url
				queueMicrotask(() => {
					if (!live.has(id)) return
					emit({ _tag: "Start", id })
					emit({ _tag: "Commit", id, url })
					emit({ _tag: "Title", id, title: URL.parse(url)?.hostname || url })
					if (command.op === "ui")
						emit({ _tag: "Message", id, channel: Channel.ready, payload: null })
					emit({ _tag: "Finish", id })
				})
			}
			for (const hear of hearing) hear(command)
		},
		request: (request) => {
			if (request.op === "capture")
				return Effect.succeed(request.maxWidth === undefined ? screenshot : thumbnail)
			if (request.op === "script" && request.code === IN_USE_PROBE) {
				const answer = inUse.get(request.id) ?? []
				if (answer === "Fails")
					return Effect.fail(new RequestFailed({ cause: "The page's script failed" }))
				return answer === "Silent" ? Effect.never : Effect.succeed(answer)
			}
			if (request.op === "script") {
				scripts.push(request)
				const answer = runScript
				return answer === undefined
					? Effect.fail(new RequestFailed({ cause: "No JavaScript runtime in the memory engine" }))
					: Effect.suspend(() => {
							const answered = answer(request)
							return answered === NO_ANSWER ? Effect.never : Effect.succeed(answered)
						})
			}
			if (request.op === "cookies") {
				const read = Effect.sync(() => jars.get(request.profile) ?? [])
				return cookiesTake === 0 ? read : Effect.delay(read, cookiesTake)
			}
			// No extensions in memory: none listed, and none loads.
			if (request.op === "extensions")
				return Match.value(request).pipe(
					Match.when({ action: "load" }, (): Effect.Effect<unknown, RequestFailed> =>
						Effect.fail(new RequestFailed({ cause: "No extensions in the memory engine" })),
					),
					Match.orElse(() => Effect.succeed([])),
				)
			if (request.op === "setCookies") {
				const replaced = new Set(request.cookies.map(cookieKey))
				const jar = (jars.get(request.profile) ?? []).filter((each) => !replaced.has(cookieKey(each)))
				// One already expired deletes the cookie of its key, as both engines do.
				const now = Date.now() / 1000
				const kept = request.cookies.filter(
					(each) => each.expirationDate === undefined || each.expirationDate > now,
				)
				jars.set(request.profile, [...jar, ...kept])
			}
			return Effect.succeed(null)
		},
		// Only dispose removes a page. Quitting must not mask leaked views.
		quit: () => {},
	}
	return {
		transport,
		answerThumbnail: (jpeg: string | null) => {
			thumbnail = jpeg
		},
		answerCapture: (png: string | null) => {
			screenshot = png
		},
		subscriberCount: () => messages.size + listeners.size,
		// BOUNDARY: forward raw IPC payloads to ShellBridge for protocol decoding.
		onMessage: (id: number, channel: string, receive: (payload: unknown) => void) => {
			const listener = (command: Extract<Command, { op: "message" }>) => {
				if (command.id === id && command.channel === channel) receive(command.payload)
			}
			messages.add(listener)
			return () => {
				messages.delete(listener)
			}
		},
		commands,
		/**
		 * Hears each command the shell sends, once the engine has taken it, as the host would read it: a test
		 * that answers as a host does (an event a moment later) answers here.
		 */
		onCommand: (hear: (command: Command) => void) => {
			hearing.add(hear)
			return () => {
				hearing.delete(hear)
			}
		},
		downloads: {
			start: startDownload,
			/** The downloads that have not ended, by id, oldest first. */
			ids: () => [...carried.keys()],
			/**
			 * Writes the next `bytes` of the download (all that is left, if not given) and says so; the last
			 * of them completes it. False for one not placed yet or paused, of which nothing arrives.
			 */
			arrive: (id: number, bytes = Number.POSITIVE_INFINITY) => {
				const download = carried.get(id)
				if (download?.path === undefined || download.paused) return false
				const next = download.content.subarray(download.written, download.written + bytes)
				appendFileSync(download.path, next)
				download.written += next.length
				const total = download.content.length
				emit({ _tag: "DownloadProgress", id, received: download.written, total })
				if (download.written === total) {
					carried.delete(id)
					emit({ _tag: "DownloadDone", id, state: "Completed" })
				}
				return true
			},
			/** The connection drops. */
			fail: (id: number) => endDownload(id, "Interrupted", "The network connection was lost"),
		},
		jars,
		emit,
		live,
		inUse,
		asking,
		busy,
		unloaded,
		/** Has the store take `ms` to read its cookies from now on, as a native one takes a moment. */
		delayCookies: (ms: number) => {
			cookiesTake = ms
		},
		delayViews: () => {
			delayed = true
		},
		scripts,
		/** Answers the pages' scripts with `answer` from now on, as a page with a JavaScript runtime would. */
		answerScripts: (answer: (script: PageScript) => unknown) => {
			runScript = answer
		},
	}
}
