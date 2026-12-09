/**
 * A Chrome DevTools Protocol connection over a WebSocket: Chromium's (a page, or the browser with flat
 * sessions for its pages) or Node's inspector (Electron's main process), which speak the same framing.
 */
import { ShellCommand } from "@bark/protocol"
import { Data, Deferred, type Duration, Effect, FileSystem, Option, PubSub, Schedule, Schema } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import * as Socket from "effect/socket/Socket"
import { join } from "node:path"

export class CdpError extends Data.TaggedError("CdpError")<{ readonly message: string }> {}

/** What a command's parameters may hold: they go over the wire as JSON. */
type Json = string | number | boolean | null | ReadonlyArray<Json> | CdpParams
/** A command's parameters, named as the protocol names them. */
export interface CdpParams {
	readonly [name: string]: Json | undefined
}

/** An event the other end sent, with the session it is for when it came over a flat session. */
export interface CdpEvent {
	readonly method: string
	readonly params: unknown
	readonly sessionId: string | undefined
}

/**
 * BOUNDARY: what comes over the socket is the other end's JSON. Responses carry `id`; events carry
 * `method`. `params` and `result` stay unknown here and are decoded by whoever asked.
 */
const Incoming = Schema.fromJsonString(
	Schema.Struct({
		id: Schema.optionalKey(Schema.Finite),
		method: Schema.optionalKey(Schema.String),
		params: Schema.optionalKey(Schema.Unknown),
		result: Schema.optionalKey(Schema.Unknown),
		error: Schema.optionalKey(Schema.Struct({ message: Schema.String })),
		sessionId: Schema.optionalKey(Schema.String),
	}),
)
const decodeIncoming = Schema.decodeUnknownOption(Incoming)

export interface Cdp {
	/** Sends a command and waits for its answer, which `decode` reads. */
	readonly call: <A>(
		method: string,
		params: CdpParams,
		decode: Schema.Decoder<A>,
		sessionId?: string,
	) => Effect.Effect<A, CdpError>
	/** Sends a command whose answer is not read; still fails when the command does. */
	readonly send: (method: string, params: CdpParams, sessionId?: string) => Effect.Effect<void, CdpError>
	/** Every event, for as long as the connection is open. */
	readonly events: PubSub.PubSub<CdpEvent>
}

const decoder = new TextDecoder()

/** Opens a connection for the length of the scope. */
export const connect = Effect.fn("Cdp.connect")(function* (url: string) {
	const socket = yield* Socket.makeWebSocket(url, { openTimeout: "5 seconds" })
	const writer = yield* socket.writer
	const reader = yield* socket.reader.pipe(
		Effect.mapError(
			(cause) => new CdpError({ message: `Could not connect to ${url}: ${cause.message}` }),
		),
	)
	const pending = new Map<number, Deferred.Deferred<unknown, CdpError>>()
	const events = yield* PubSub.unbounded<CdpEvent>()
	let nextId = 0

	const receive = (chunk: string | Uint8Array) =>
		Effect.gen(function* () {
			const message = decodeIncoming(typeof chunk === "string" ? chunk : decoder.decode(chunk))
			if (Option.isNone(message)) return
			const { id, method, params, result, error, sessionId } = message.value
			if (id !== undefined) {
				const waiting = pending.get(id)
				pending.delete(id)
				if (waiting === undefined) return
				yield* error === undefined
					? Deferred.succeed(waiting, result)
					: Deferred.fail(waiting, new CdpError({ message: error.message }))
			} else if (method !== undefined) {
				yield* PubSub.publish(events, { method, params, sessionId })
			}
		})

	yield* reader.pull.pipe(
		Effect.flatMap((chunks) => Effect.forEach(chunks, receive, { discard: true })),
		Effect.forever,
		Effect.catch((cause) =>
			Effect.forEach(
				[...pending.values()],
				(waiting) =>
					Deferred.fail(waiting, new CdpError({ message: `Connection closed: ${cause.message}` })),
				{ discard: true },
			),
		),
		Effect.forkScoped,
	)

	const request = (method: string, params: CdpParams, sessionId: string | undefined) =>
		Effect.gen(function* () {
			const id = ++nextId
			const answer = yield* Deferred.make<unknown, CdpError>()
			pending.set(id, answer)
			const message = JSON.stringify(
				sessionId === undefined ? { id, method, params } : { id, method, params, sessionId },
			)
			return yield* writer.write(message).pipe(
				Effect.mapError((cause) => new CdpError({ message: `${method}: ${cause.message}` })),
				Effect.andThen(Deferred.await(answer)),
				Effect.timeoutOrElse({
					duration: "30 seconds",
					orElse: () => Effect.fail(new CdpError({ message: `${method} got no answer` })),
				}),
				// Whatever became of it, a failed write too, it is no longer waited for.
				Effect.ensuring(Effect.sync(() => pending.delete(id))),
			)
		})

	const cdp: Cdp = {
		call: (method, params, decode, sessionId) =>
			request(method, params, sessionId).pipe(
				Effect.flatMap((result) =>
					Schema.decodeUnknownEffect(decode)(result).pipe(
						Effect.mapError(
							(cause) =>
								new CdpError({
									message: `${method} answered unexpectedly: ${cause.message}`,
								}),
						),
					),
				),
			),
		send: (method, params, sessionId) => Effect.asVoid(request(method, params, sessionId)),
		events,
	}
	return cdp
})

/** What `Runtime.evaluate` answers with `returnByValue`: the value, or the exception it threw. */
const Evaluated = <A>(value: Schema.Decoder<A>) =>
	Schema.Struct({
		result: Schema.Struct({ value: Schema.optionalKey(value) }),
		exceptionDetails: Schema.optionalKey(
			Schema.Struct({
				text: Schema.String,
				exception: Schema.optionalKey(
					Schema.Struct({ description: Schema.optionalKey(Schema.String) }),
				),
			}),
		),
	})

/**
 * Runs `expression` in the connection's page (or main process) and reads its value, awaiting it when it is
 * a promise. A value of `undefined` reads as `Schema.Undefined` would.
 */
export const evaluate = <A>(
	cdp: Cdp,
	expression: string,
	value: Schema.Decoder<A>,
	sessionId?: string,
): Effect.Effect<A, CdpError> =>
	cdp
		.call(
			"Runtime.evaluate",
			{ expression, returnByValue: true, awaitPromise: true },
			Evaluated(value),
			sessionId,
		)
		.pipe(
			Effect.flatMap(({ result, exceptionDetails }) => {
				if (exceptionDetails !== undefined)
					return Effect.fail(
						new CdpError({
							message: exceptionDetails.exception?.description ?? exceptionDetails.text,
						}),
					)
				return Schema.decodeUnknownEffect(value)(result.value).pipe(
					Effect.mapError(
						(cause) => new CdpError({ message: `Unexpected value: ${cause.message}` }),
					),
				)
			}),
		)

/** BOUNDARY: one of Chromium's `/json/list` targets. */
const Target = Schema.Struct({ type: Schema.String, url: Schema.String, webSocketDebuggerUrl: Schema.String })

/**
 * The DevTools addresses of a Bark started with `--remote-debugging-port=0` in `profile`: its UI's view,
 * and Chromium's endpoint for the browser. Chromium writes the port it took and the browser's path to
 * `DevToolsActivePort` once its DevTools server is up, and the UI is listed once it has loaded, so this
 * asks again until both are there, for at most `timeout`.
 */
export const findTargets = Effect.fn("Cdp.findTargets")(function* (
	profile: string,
	timeout: Duration.Input = "30 seconds",
) {
	const fs = yield* FileSystem.FileSystem
	const http = yield* HttpClient.HttpClient
	return yield* Effect.gen(function* () {
		const [port, browserPath] = (yield* fs.readFileString(join(profile, "DevToolsActivePort"))).split(
			"\n",
		)
		if (port === undefined || browserPath === undefined)
			return yield* new CdpError({ message: "no DevTools port yet" })
		const targets = yield* http
			.get(`http://127.0.0.1:${port}/json/list`)
			.pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(Target))))
		const ui = targets.find((target) => target.type === "page" && target.url.endsWith("/index.html"))
		if (ui === undefined) return yield* new CdpError({ message: "the UI has not loaded yet" })
		return { ui: ui.webSocketDebuggerUrl, browser: `ws://127.0.0.1:${port}${browserPath.trim()}` }
	}).pipe(
		Effect.retry({ schedule: Schedule.spaced("100 millis") }),
		Effect.timeoutOrElse({
			duration: timeout,
			orElse: () => Effect.fail(new CdpError({ message: "Bark's UI did not come up" })),
		}),
	)
})

const encodeCommand = Schema.encodeSync(ShellCommand)

/** Sends `command` from the UI's view, as the sidebar does through its bridge. */
export const sendCommand = (ui: Cdp, command: ShellCommand) =>
	evaluate(ui, `window.bark.send(${JSON.stringify(encodeCommand(command))})`, Schema.Unknown)
