/**
 * One native process's line, as the Rune host has it. The host's windows, UI and desktop speak on its
 * untagged lines (`ChromeTransport`); each engine's pages speak on lines that carry the engine's tag
 * (`"engine": "webkit"`), and each engine has a `PageTransport` of its own over them (`pages`). Nothing is
 * told apart by its id. Requests of the host and of every engine share one table of serials, and an answer
 * settles a request only when it comes on a line of whoever asked.
 */
import { type EngineName, engineTag } from "@bark/engine"
import { constVoid } from "effect/Function"
import { Effect, Option, Schema } from "effect"
import type { EngineHooks, PlatformEngine } from "./platform.ts"
import {
	type Command,
	Event,
	PAGE_CHANNELS,
	RequestFailed,
	type PageTransportDefinition,
} from "./transport.ts"

type PageEvent = Extract<Event, { _tag: "Start" | "Commit" | "Crash" | "Failed" | "Certificate" }>
type PageCapabilities = Pick<
	PageTransportDefinition,
	"isolatedWorlds" | "features" | "keepsPages" | "drive" | "automates" | "asksToLeave"
>

/**
 * An engine's adapter: what the engine is (`name`, which its tag on the line is made of), what its pages
 * do, and what it adds to the line. It knows nothing of the other engines a platform has. The line owns
 * the pipe, request serials, desktop dialogs and trusted UI messages; each launch gets fresh adapter
 * state (`connect`), and everything the adapter sends carries the engine's tag and `fields`.
 */
export interface NativeEngine<N extends EngineName = EngineName> extends PageCapabilities {
	readonly name: N
	readonly hooks?: EngineHooks
	/** What every command and request sent to the engine carries beside its tag, from the browser's folder. */
	readonly fields?: (root: string) => Readonly<Record<string, string>>
	readonly connect?: (send: (command: Readonly<Record<string, unknown>>) => void) => {
		readonly create?: (id: number) => Readonly<Record<string, string>> | undefined
		readonly dispose?: (id: number) => void
		readonly close?: () => void
		/** A line of the engine's that is no event (`false` when the adapter does not know it either). */
		readonly extra?: (line: string) => boolean
		readonly translate?: (event: PageEvent) => PageEvent
	}
}

/** An engine on the line: what a platform composes (`PlatformEngine`), and what its lines carry (`stamp`). */
export interface EngineLine extends PlatformEngine {
	readonly stamp: Readonly<Record<string, string>>
}

const parse = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))
const decode = Schema.decodeUnknownOption(Event)
const tagOf = Schema.decodeUnknownOption(Schema.Struct({ engine: Schema.String }))

// A shared native process still has distinct recipients for UI state and page events.
const eventBus = () => {
	const listeners = new Set<(event: Event) => void>()
	return {
		listen: (listener: (event: Event) => void) => {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		dispatch: (event: Event) => {
			for (const listener of listeners) listener(event)
		},
	}
}

/** What a page request may take before it fails: what it asks a person is asked of the host, not here. */
const PAGE_REQUEST_TIMEOUT = "15 seconds"

/**
 * One native process's line: the host's on its untagged lines, and each engine's on its tag's (`pages`).
 * `stop` ends the process; `quit` does, once, and fails every request still waiting.
 */
export const nativeLine = (write: (line: string) => void, stop: () => void) => {
	/** Each request waiting for its answer, and the tag of whoever it was sent to (none: the host's). */
	const pending = new Map<
		number,
		{
			readonly tag: string | undefined
			readonly name: string
			// BOUNDARY: JavaScript evaluation can return any JSON value.
			readonly resume: (reply: Effect.Effect<unknown, RequestFailed>) => void
		}
	>()
	const failed = (cause: unknown) => Effect.fail(new RequestFailed({ cause }))
	const chromeEvents = eventBus()
	/** Each engine on the line, by its tag: where its lines go, and what its adapter makes of the extra ones. */
	const engines = new Map<
		string,
		{
			readonly name: string
			readonly route: (event: Event) => void
			readonly extra: (line: string) => boolean
			readonly close: () => void
		}
	>()
	let next = 0
	let stopped = false
	const quit = () => {
		if (stopped) return
		stopped = true
		for (const engine of engines.values()) engine.close()
		stop()
		for (const { name, resume } of pending.values()) resume(failed(name + " stopped"))
	}
	/** The answer to request `id`, when the line it came on is of whoever the request was sent to. */
	const answer = (tag: string | undefined, { id, error, value }: Extract<Event, { _tag: "Result" }>) => {
		const asked = pending.get(id)
		if (asked !== undefined && asked.tag === tag)
			asked.resume(error === undefined ? Effect.succeed(value) : failed(error))
	}
	/**
	 * An untagged line: the host's answers, and what its windows say. A page's event always names its
	 * engine, and the UI's messages and resources are the shell's own (`ChromeTransport.dispatch`), never
	 * the native process's to say.
	 */
	const hostRoute = Event.matchOrElse(
		{
			Result: (event) => answer(undefined, event),
			Key: chromeEvents.dispatch,
			Size: chromeEvents.dispatch,
			FullScreen: chromeEvents.dispatch,
			Maximized: chromeEvents.dispatch,
			Minimized: chromeEvents.dispatch,
			Resigned: chromeEvents.dispatch,
			Sight: chromeEvents.dispatch,
			Shortcut: chromeEvents.dispatch,
			Close: chromeEvents.dispatch,
		},
		constVoid,
	)
	const receive = (line: string) => {
		if (stopped) return
		const value = Option.getOrUndefined(parse(line))
		const tag = Option.getOrUndefined(tagOf(value))?.engine
		const decoded = decode(value)
		if (tag === undefined) {
			if (Option.isSome(decoded)) hostRoute(decoded.value)
			else console.warn("Invalid native event")
			return
		}
		// A line that names an engine is that engine's, or nobody's.
		const engine = engines.get(tag)
		if (engine === undefined) console.warn("A native line of an engine that is not here: " + tag)
		else if (Option.isSome(decoded)) engine.route(decoded.value)
		else if (!engine.extra(line)) console.warn("Invalid " + engine.name + " event")
	}
	/**
	 * Sends `request` and waits for the answer to it, however long that takes: what it asks a person (an
	 * alert, a file picker) is answered when they answer. Only a line of the engine `tag` names answers a
	 * request sent to it, and only an untagged line one of the host's own.
	 */
	// BOUNDARY: the native side's answer is decoded by whoever asked.
	const callAs = (tag: string | undefined, name: string, request: Readonly<Record<string, unknown>>) =>
		Effect.suspend(() => {
			if (stopped) return failed(name + " stopped")
			const serial = ++next
			return Effect.callback<unknown, RequestFailed>((resume) => {
				// The embedded host can reply during the write.
				pending.set(serial, { tag, name, resume })
				try {
					write(JSON.stringify({ ...request, serial }))
				} catch (cause) {
					resume(failed(cause))
				}
			}).pipe(Effect.ensuring(Effect.sync(() => pending.delete(serial))))
		})
	/**
	 * `engine`'s pages, as a line of their own: everything sent on it carries the engine's tag and its
	 * fields (from `root`, the browser's folder), and it hears only lines that carry the tag. Quitting it
	 * leaves the process to the host. An engine is on the line once.
	 */
	const pages = (engine: NativeEngine, root: string): EngineLine => {
		const { connect, hooks, fields, name, ...capabilities } = engine
		const tag = engineTag(name)
		if (engines.has(tag)) throw new Error(name + " is on the native line already")
		const stamp = { ...fields?.(root), engine: tag }
		const adapter = connect?.((command) => {
			if (!stopped) write(JSON.stringify({ ...command, ...stamp }))
		})
		const events = eventBus()
		const translate = (event: PageEvent) => events.dispatch(adapter?.translate?.(event) ?? event)
		engines.set(tag, {
			name,
			// What an engine's line says: its answers, and its pages' events. It never speaks for a window
			// or the UI, and never asks for a profile's resources.
			route: Event.matchOrElse(
				{
					Result: (event) => answer(tag, event),
					Key: constVoid,
					Size: constVoid,
					// What it says is full screen is a page's element, never a window.
					FullScreen: events.dispatch,
					Maximized: constVoid,
					Minimized: constVoid,
					Resigned: constVoid,
					Sight: constVoid,
					Shortcut: constVoid,
					Resource: constVoid,
					// Only the in-process UI may publish commands or fetch privileged profile resources.
					Message: (event) => {
						if (PAGE_CHANNELS.has(event.channel)) events.dispatch(event)
					},
					Start: translate,
					Commit: translate,
					Crash: translate,
					Failed: translate,
					Certificate: translate,
				},
				events.dispatch,
			),
			extra: (line) => adapter?.extra?.(line) ?? false,
			close: () => adapter?.close?.(),
		})
		const transport: PageTransportDefinition = {
			...capabilities,
			name,
			listen: events.listen,
			send: (cmd: Command) => {
				if (stopped) return
				// In-process documents and their state never cross the page pipe.
				if (cmd.op === "createUi" || cmd.op === "ui" || cmd.op === "message" || cmd.op === "resource")
					return
				if (cmd.op === "create") {
					const created = adapter?.create?.(cmd.id)
					if (created) return write(JSON.stringify({ ...created, ...cmd, ...stamp }))
				}
				if (cmd.op === "dispose") adapter?.dispose?.(cmd.id)
				write(JSON.stringify({ ...cmd, ...stamp }))
			},
			request: (request) =>
				callAs(tag, name, { ...request, ...stamp }).pipe(
					Effect.timeoutOrElse({
						duration: PAGE_REQUEST_TIMEOUT,
						orElse: () => failed(name + " request timed out"),
					}),
				),
			quit: constVoid,
		}
		return { name, ...(hooks !== undefined && { hooks }), transport, stamp }
	}
	return {
		receive,
		pages,
		/** The host's windows' events, and those the shell says for its own UI (`dispatch`). */
		chromeEvents,
		/** BOUNDARY: a request of the host's (a desktop dialog, the Keychain), answered on an untagged line. */
		ask: (request: Readonly<Record<string, unknown>>) =>
			callAs(undefined, "Bark's native process", request),
		quit,
	}
}
