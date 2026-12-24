import {
	type BrowserState,
	type BrowserSnapshot,
	BrowserUpdate,
	applyBrowserUpdate,
	applyHistoryUpdate,
	type History,
	type HistorySnapshot,
	HistoryUpdate,
	PaletteMemory,
	SuggestedSearches,
	VisitPage,
	ShellCommand,
	type SyncRequest,
} from "@bark/protocol"
import { Context, Effect, Option, Queue, Schema, Stream } from "effect"

/**
 * The channels a Rune document (`rune/Document.ts`) has to the shell: the shell's `BrowserUpdate`s,
 * history, palette memory and search suggestions coming in, on `Channel.*`, and its commands, sync requests
 * and asks for a whole snapshot going out. Tests and the offscreen flows give the same channels over the
 * in-memory shell.
 *
 * BOUNDARY: its payloads arrive unparsed and are decoded with `@bark/protocol` in `browserStates` and `fromChannel`.
 */
export interface DocumentChannels {
	readonly sync?: (request: SyncRequest) => void
	/** Asks the shell for a whole snapshot of its state (`Channel.ready`): on connecting, and after a gap. */
	readonly ready: () => void
	/** A command for the shell (`Channel.command`). */
	readonly send: (command: typeof ShellCommand.Encoded) => void
	readonly onState: (listener: (state: unknown) => void) => () => void
	/** A page of the History sheet's visits (`Channel.visitPage`); a view with no History sheet has none. */
	readonly onVisitPage?: (listener: (page: unknown) => void) => () => void
	readonly onHistory: (listener: (history: unknown) => void) => () => void
	/** The palette's memory (`Channel.paletteMemory`); a view with no palette has none. */
	readonly onPaletteMemory?: (listener: (memory: unknown) => void) => () => void
	/** The search engine's suggestions (`Channel.searchSuggestions`); a view with no palette has none. */
	readonly onSearchSuggestions?: (listener: (suggested: unknown) => void) => () => void
}

const decodeUpdate = Schema.decodeUnknownOption(BrowserUpdate)
const decodeHistory = Schema.decodeUnknownOption(HistoryUpdate)
const decodeVisitPage = Schema.decodeUnknownOption(VisitPage)
const decodePaletteMemory = Schema.decodeUnknownOption(PaletteMemory)
const decodeSuggestedSearches = Schema.decodeUnknownOption(SuggestedSearches)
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
 * Emits `states` only while `active(state)` holds, plus the single transition state when it becomes inactive
 * (so exit animations still capture `leaving` without waking closed overlays on every update).
 */
export const activeBrowserStates = (
	states: Stream.Stream<BrowserState>,
	active: (state: BrowserState) => boolean,
): Stream.Stream<BrowserState> =>
	Stream.suspend(() => {
		let wasActive = false
		return Stream.filter(states, (state) => {
			const isActive = active(state)
			if (!isActive && !wasActive) return false
			wasActive = isActive
			return true
		})
	})

/** One subscription and one decoded snapshot per document, shared by all mounted components. */
const browserStates = (channels: DocumentChannels, onSnapshot?: (state: BrowserState) => void) => {
	const listeners = new Set<(state: BrowserState) => void>()
	let current: BrowserSnapshot | undefined
	let stop: (() => void) | undefined
	let recovering = false
	const connect = () => {
		stop = channels.onState((payload) => {
			const update = decodeUpdate(payload)
			const next = Option.isSome(update) ? applyBrowserUpdate(current, update.value) : undefined
			if (!next) {
				current = undefined
				if (!recovering) {
					recovering = true
					channels.ready()
				}
				return
			}
			recovering = false
			current = next
			// Native surface state belongs to the document. Update it once, before
			// component queues can independently drain a burst of older revisions.
			onSnapshot?.(next.state)
			for (const listener of listeners) listener(next.state)
		})
		channels.ready()
	}
	const subscribe = (active?: (state: BrowserState) => boolean) =>
		Stream.callback<BrowserState>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					let wasActive = false
					const receive =
						active === undefined
							? (state: BrowserState) => void Queue.offerUnsafe(queue, state)
							: (state: BrowserState) => {
									const isActive = active(state)
									if (!isActive && !wasActive) return
									wasActive = isActive
									Queue.offerUnsafe(queue, state)
								}
					listeners.add(receive)
					if (current) receive(current.state)
					if (!stop) connect()
					return receive
				}),
				(receive) =>
					Effect.sync(() => {
						listeners.delete(receive)
						if (listeners.size === 0) {
							stop?.()
							stop = undefined
							current = undefined
							recovering = false
						}
					}),
			),
		)
	return {
		states: subscribe(),
		statesWhen: (active: (state: BrowserState) => boolean) => subscribe(active),
	}
}

/** The history as it changes, put together from what the shell sends of it (`HistoryUpdate`). */
const histories = (channels: DocumentChannels): Stream.Stream<History> =>
	Stream.suspend(() => {
		let held: HistorySnapshot | undefined
		return fromChannel(
			channels.onHistory,
			(payload) =>
				Option.flatMap(decodeHistory(payload), (update) => {
					held = applyHistoryUpdate(held, update)
					// Changes to a history this view does not hold: the shell starts over with a whole one.
					if (held === undefined) channels.ready()
					return Option.fromUndefinedOr(held?.history)
				}),
			() => undefined,
		)
	})

export const bridgeFrom = (channels: DocumentChannels, onSnapshot?: (state: BrowserState) => void) => {
	const { states, statesWhen } = browserStates(channels, onSnapshot)
	return {
		states,
		statesWhen,
		sync: (request: SyncRequest) => channels.sync?.(request),
		// The shell sends it while the palette is open, so it needs no asking.
		visitPages:
			channels.onVisitPage === undefined
				? Stream.empty
				: fromChannel(channels.onVisitPage, decodeVisitPage, () => undefined),
		histories: histories(channels),
		paletteMemories:
			channels.onPaletteMemory === undefined
				? Stream.empty
				: fromChannel(channels.onPaletteMemory, decodePaletteMemory, () => undefined),
		suggestedSearches:
			channels.onSearchSuggestions === undefined
				? Stream.empty
				: fromChannel(channels.onSearchSuggestions, decodeSuggestedSearches, () => undefined),
		send: (command: ShellCommand) => Effect.sync(() => channels.send(encodeCommand(command))),
		/**
		 * Sends the command now, from inside a DOM event's own task. A Command's fiber starts in a later
		 * task, and after a click Chromium draws a frame before it runs any, so `send` reaches the shell a
		 * frame late; this is for the one command that has to be there first, selecting a clicked tab.
		 */
		sendNow: (command: ShellCommand) => channels.send(encodeCommand(command)),
	}
}

export class ShellBridge extends Context.Service<ShellBridge, ReturnType<typeof bridgeFrom>>()(
	"bark/ShellBridge",
) {}
