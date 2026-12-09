/**
 * The DevTools protocol, as agent control speaks it to a page's client (`Page.devTools`): commands sent
 * and their answers decoded, failing as `ControlError`s, and the answers more than one caller reads.
 */
import { Effect, Schema } from "effect"
import type { DevTools, Page } from "../engine/Engine.ts"
import { fail } from "./errors.ts"

/** How long one try at a picture may wait for the page's frame, and how many tries it gets. */
const CAPTURE_TRY_MS = 3_000
const CAPTURE_TRIES = 3

/** A DevTools protocol command's parameters, as JSON. */
type ProtocolValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| ReadonlyArray<ProtocolValue>
	| ProtocolParams
export interface ProtocolParams {
	readonly [field: string]: ProtocolValue
}

export const Screenshot = Schema.Struct({ data: Schema.String })
export const LayoutMetrics = Schema.Struct({
	cssContentSize: Schema.Struct({ width: Schema.Finite, height: Schema.Finite }),
	cssVisualViewport: Schema.Struct({ clientWidth: Schema.Finite, clientHeight: Schema.Finite }),
})
export const FrameTree = Schema.Struct({
	frameTree: Schema.Struct({ frame: Schema.Struct({ id: Schema.String }) }),
})
/** What `Runtime.evaluate` and `Runtime.callFunctionOn` answer. */
export const Evaluated = Schema.Struct({
	result: Schema.Struct({
		objectId: Schema.optional(Schema.String),
		value: Schema.optional(Schema.Unknown),
	}),
	exceptionDetails: Schema.optional(
		Schema.Struct({
			text: Schema.String,
			exception: Schema.optional(Schema.Struct({ description: Schema.optional(Schema.String) })),
		}),
	),
})

/**
 * BOUNDARY: a DevTools protocol command, in a frame's session or, without one, the page's own; the
 * caller decodes its answer.
 */
export const send = (client: DevTools, method: string, params: ProtocolParams, session?: string) =>
	client
		.send(method, params, session)
		.pipe(Effect.mapError(({ message }) => fail("PageError", `${method} failed: ${message}`)))

/** BOUNDARY: decodes a protocol answer, or what a page script gave; `what` names it in the error. */
export const decode = <T>(schema: Schema.Decoder<T>, raw: unknown, what: string) =>
	Schema.decodeUnknownEffect(schema)(raw).pipe(
		Effect.mapError(() => fail("PageError", `Unexpected answer from ${what}`)),
	)

/**
 * A picture of an offscreen page, as `Page.captureScreenshot` takes it with `params`. The picture is
 * taken from the page's next frame, and an offscreen page draws only when something in it changes: one
 * that has settled may never draw again, and the picture waits for good. Each try asks for a frame first,
 * and one that still gets none asks again.
 */
export const pictureFrame = (page: Page, client: DevTools, params: ProtocolParams, what: string) =>
	Effect.suspend(() => {
		page.invalidate()
		return send(client, "Page.captureScreenshot", params)
	}).pipe(
		Effect.timeoutOrElse({
			duration: CAPTURE_TRY_MS,
			orElse: () => Effect.fail(fail("Timeout", `${what} drew no frame to picture`)),
		}),
		Effect.retry({ times: CAPTURE_TRIES - 1, while: (error) => error.reason === "Timeout" }),
		Effect.flatMap((raw) => decode(Screenshot, raw, "Page.captureScreenshot")),
		Effect.map((shot) => new Uint8Array(Buffer.from(shot.data, "base64"))),
	)
