/**
 * A Chrome DevTools Protocol connection over a WebSocket: Chromium's (a page, or the browser with flat
 * sessions for its pages) or Node's inspector (Electron's main process), which speak the same framing.
 */
import { Data, Deferred, Effect, Option, PubSub, Schema } from "effect"
import * as Socket from "effect/socket/Socket"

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
