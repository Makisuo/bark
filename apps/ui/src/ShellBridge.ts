import { BrowserState, History, ShellCommand } from "@bark/protocol"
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
	readonly onHistory: (listener: (history: unknown) => void) => () => void
}

/** How an extension's toolbar button is clicked: where its popup opens, and for which tab. */
interface ExtensionActivation {
	readonly eventType: "click"
	readonly extensionId: string
	/** `-1` is the active tab. */
	readonly tabId: number
	readonly alignment: string
	readonly anchorRect: {
		readonly x: number
		readonly y: number
		readonly width: number
		readonly height: number
	}
}

/**
 * What `electron-chrome-extensions` exposes as `window.browserAction` from the same preload, for its
 * `<browser-action-list>`: `activate` is the click on one of that list's buttons.
 */
interface BrowserActionPreload {
	readonly activate: (partition: string, details: ExtensionActivation) => void
}

declare global {
	interface Window {
		readonly bark?: BarkPreload
		readonly browserAction?: BrowserActionPreload
	}
}

const decodeState = Schema.decodeUnknownOption(BrowserState)
const decodeHistory = Schema.decodeUnknownOption(History)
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
 * The shell, as the UI sees it: the browser's state as it changes, the profile's history for the command
 * palette, and a way to send it commands. Outside the shell (the page opened in a plain
 * browser) nothing arrives and commands go nowhere.
 */
export class ShellBridge extends Context.Service<ShellBridge>()("bark/ShellBridge", {
	make: Effect.sync(() => {
		const preload = window.bark
		if (preload === undefined) {
			return {
				states: Stream.never,
				histories: Stream.never,
				send: (_command: ShellCommand) => Effect.void,
				sendNow: (_command: ShellCommand) => undefined,
				activateExtension: (_partition: string, _details: ExtensionActivation) => Effect.void,
			}
		}
		return {
			states: fromChannel(preload.onState, decodeState, preload.ready),
			// The shell sends it while the palette is open, so it needs no asking.
			histories: fromChannel(preload.onHistory, decodeHistory, () => undefined),
			send: (command: ShellCommand) => Effect.sync(() => preload.send(encodeCommand(command))),
			/**
			 * Sends the command now, from inside a DOM event's own task. A Command's fiber starts in a later
			 * task, and after a click Chromium draws a frame before it runs any, so `send` reaches the shell a
			 * frame late; this is for the one command that has to be there first, selecting a clicked tab.
			 */
			sendNow: (command: ShellCommand) => preload.send(encodeCommand(command)),
			/** Clicks an extension's toolbar button, as `<browser-action-list>` does for its own. */
			activateExtension: (partition: string, details: ExtensionActivation) =>
				Effect.sync(() => window.browserAction?.activate(partition, details)),
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}

/** Only the trusted frame owner chooses a command. The source of a widget cannot access this bridge. */
export const sendWidgetEvent = (command: Extract<ShellCommand, { _tag: "BackModCommand" | "SetModState" }>) =>
	window.bark?.send(encodeCommand(command))
