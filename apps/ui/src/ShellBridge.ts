import { BrowserState, ShellCommand, UiRequest } from "@bark/protocol"
import { Context, Effect, Layer, Option, Queue, Schema, Stream } from "effect"

/**
 * What the shell's preload exposes as `window.bark` (`apps/shell/src/preload.ts`).
 *
 * BOUNDARY: its payloads arrive unparsed and are decoded with `@bark/protocol` in `fromChannel`.
 */
interface BarkPreload {
	readonly ready: () => void
	readonly send: (command: typeof ShellCommand.Encoded) => void
	readonly onState: (listener: (state: unknown) => void) => () => void
	readonly onUiRequest: (listener: (request: unknown) => void) => () => void
}

declare global {
	interface Window {
		readonly bark?: BarkPreload
	}
}

const decodeState = Schema.decodeUnknownOption(BrowserState)
const decodeRequest = Schema.decodeUnknownOption(UiRequest)
const encodeCommand = Schema.encodeSync(ShellCommand)

const fromChannel = <A>(
	subscribe: (listener: (payload: unknown) => void) => () => void,
	decode: (payload: unknown) => Option.Option<A>,
	onSubscribed: () => void,
) =>
	Stream.callback<A>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const unsubscribe = subscribe((payload) => {
					const decoded = decode(payload)
					if (Option.isSome(decoded)) Queue.offerUnsafe(queue, decoded.value)
				})
				onSubscribed()
				return unsubscribe
			}),
			(unsubscribe) => Effect.sync(unsubscribe),
		),
	)

/**
 * The shell, as the UI sees it: the browser's state as it changes, the shell's requests (from the app
 * menu's shortcuts), and a way to send it commands. Outside the shell (the page opened in a plain
 * browser) nothing arrives and commands go nowhere.
 */
export class ShellBridge extends Context.Service<ShellBridge>()("bark/ShellBridge", {
	make: Effect.sync(() => {
		const preload = window.bark
		if (preload === undefined) {
			return {
				states: Stream.never,
				requests: Stream.never,
				send: (_command: ShellCommand) => Effect.void,
			}
		}
		return {
			states: fromChannel(preload.onState, decodeState, preload.ready),
			requests: fromChannel(preload.onUiRequest, decodeRequest, () => {}),
			send: (command: ShellCommand) => Effect.sync(() => preload.send(encodeCommand(command))),
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
