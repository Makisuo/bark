import type { ShellCommand } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Clock, Context, Effect, Layer, Scheduler } from "effect"
import { TestClock } from "effect/testing"
import { HtmlPlay } from "@effect/ui/html/testing"
import { TestHost } from "@effect/ui/testing"
import { overlayHostWith } from "./test-play.ts"
import { App } from "./App.ts"
import { Overlay } from "./Overlay.ts"
import { bridgeFrom, ShellBridge } from "./ShellBridge.ts"
import { withBrowser, memoryBrowser, volatileProfiles } from "../../shell/src/engine/portable/test-browser.ts"
import type { memoryEngine } from "../../shell/src/engine/portable/memory.ts"
import type { Browser } from "../../shell/src/browser.ts"

type Memory = ReturnType<typeof memoryEngine>

/**
 * Two documents, each with its own IPC state baseline and the same browser clock. `chromium` carries
 * Chromium's pages in `Hybrid` mode, and nothing otherwise.
 */
const mount = (memory: Memory, chromium: Memory) =>
	Effect.gen(function* () {
		const commands: Array<ShellCommand["_tag"]> = []
		const documentBridge = (name: "overlay" | null) =>
			Effect.gen(function* () {
				const view = memory.commands.find(
					(cmd) => cmd.op === "ui" && (cmd.query.view ?? null) === name,
				)
				if (!view) return yield* Effect.die(new Error("Missing UI view"))
				const id = view.id
				return bridgeFrom({
					sync: (payload) => memory.emit({ _tag: "Message", id, channel: Channel.sync, payload }),
					send: (payload) => {
						commands.push(payload._tag)
						memory.emit({ _tag: "Message", id, channel: Channel.command, payload })
					},
					ready: () => memory.emit({ _tag: "Message", id, channel: Channel.ready, payload: null }),
					onState: (receive) => memory.onMessage(id, Channel.state, receive),
					onHistory: (receive) => memory.onMessage(id, Channel.history, receive),
					onPaletteMemory: (receive) => memory.onMessage(id, Channel.paletteMemory, receive),
					onSearchSuggestions: (receive) =>
						memory.onMessage(id, Channel.searchSuggestions, receive),
					onVisitPage: (receive) => memory.onMessage(id, Channel.visitPage, receive),
				})
			})
		const app = yield* HtmlPlay.make(App, {}).pipe(
			Effect.provideService(ShellBridge, yield* documentBridge(null)),
		)
		const play = yield* HtmlPlay.make(Overlay, {}).pipe(
			Effect.provideService(ShellBridge, yield* documentBridge("overlay")),
		)
		yield* publish
		return { app, play, commands, memory, chromium }
	})

/** How far each play test's wall clock has run ahead of its timers (`sleepThrough`). */
const aheadOf = new WeakMap<Clock.Clock, { ms: number }>()

/**
 * The test clock, whose wall time can run ahead of its timers, as a Mac's does across a night asleep: the
 * next timer to fire sees the hours gone without each timer between having fired (an hour of the page edge's
 * one-second check alone is thousands of wakes, which outlast a test on a busy machine).
 */
const clockLayer = Layer.effectContext(
	Effect.gen(function* () {
		const clock = yield* Clock.Clock
		// The test clock's own context, its scheduler with it.
		const context = yield* Effect.context<never>()
		const ahead = { ms: 0 }
		const currentTimeMillisUnsafe = () => clock.currentTimeMillisUnsafe() + ahead.ms
		const currentTimeNanosUnsafe = () => clock.currentTimeNanosUnsafe() + BigInt(ahead.ms) * 1_000_000n
		// The test clock's methods are its own arrow functions, so a copy keeps them working (`TestClock.adjust`).
		const leaping: Clock.Clock = {
			...clock,
			currentTimeMillisUnsafe,
			currentTimeNanosUnsafe,
			currentTimeMillis: Effect.sync(currentTimeMillisUnsafe),
			currentTimeNanos: Effect.sync(currentTimeNanosUnsafe),
		}
		aheadOf.set(leaping, ahead)
		return Context.add(context, Clock.Clock, leaping)
	}),
).pipe(Layer.provide(TestClock.layer()))

/** Moves the wall clock `ms` on with no timer firing, as a Mac asleep does; the next timer sees it. */
export const sleepThrough = (ms: number) =>
	Effect.withFiber((fiber) => {
		const ahead = aheadOf.get(fiber.getRef(Clock.Clock))
		if (ahead === undefined) return Effect.die(new Error("sleepThrough runs only in withBrowserPlay"))
		ahead.ms += ms
		return Effect.void
	})

// Let the shell publish its batched updates before settling the renderer.
export const publish = TestClock.adjust("32 millis").pipe(Effect.andThen(TestHost.settle))

/**
 * How long, in milliseconds of real time, `publishUntil` leaves the disk before its next look: 1 at first, then
 * more the longer the answer takes, about two seconds over 100 looks. A look costs one frame of the test's clock
 * however long the pause, so a slow machine gives the disk more time and the browser's timers none.
 */
const pauseBefore = (look: number) => Math.min(Math.max(1, look - 20), 30)

// File-backed operations complete outside TestClock. Advance one frame at a time
// until the browser or a rendered view observes the reply, then one more so every view has drawn it.
// Never repeat an input.
export const publishUntil = (description: string, ready: () => boolean, attempts = 100) =>
	Effect.gen(function* () {
		for (let look = 0; look <= attempts; look++) {
			yield* TestClock.withLive(Effect.sleep(pauseBefore(look)))
			yield* publish
			if (ready()) return yield* publish
		}
		return yield* Effect.die(new Error("Timed out waiting for " + description))
	})

type PlaySteps<E> = (
	views: Effect.Success<ReturnType<typeof mount>>,
	browser: Browser["Service"],
	root: string,
) => Effect.Effect<void, E, TestHost.TestHost>

type PlayOptions<E> = Pick<
	NonNullable<Parameters<typeof withBrowser>[1]>,
	"desktop" | "features" | "webKitFeatures" | "files" | "history" | "pins" | "engines" | "siteEngines"
> & {
	readonly storage?: "Memory" | "Disk"
	readonly afterRestart?: PlaySteps<E>
	readonly runtime?: ReturnType<typeof memoryBrowser>
	readonly services?: Omit<NonNullable<Parameters<typeof memoryBrowser>[0]>, "storage">
	/** When the UI's renders run among the test scheduler's work (`TestHost.Flush`); queued by default. */
	readonly flush?: TestHost.Flush
	/** What runs the browser's fibers under the test clock, for a test that asks whether any is still going. */
	readonly scheduler?: Scheduler.Scheduler
}

const runSteps =
	<E>(steps: PlaySteps<E>, flush?: TestHost.Flush) =>
	(
		browser: Browser["Service"],
		memory: Memory,
		_engine: unknown,
		root: string,
		_desktop: unknown,
		chromium: Memory,
	) =>
		mount(memory, chromium).pipe(
			Effect.flatMap((views) => steps(views, browser, root)),
			Effect.scoped,
			Effect.provide(overlayHostWith(flush)),
		)

export const withBrowserPlay = <E>(
	steps: PlaySteps<E>,
	/** `Hybrid` runs Chromium's and WebKit's pages side by side, as the Rune host does (`content/compose.ts`). */
	mode: "Memory" | "Hybrid" | "FirstLaunch" = "Memory",
	{
		services,
		storage = "Memory",
		runtime,
		afterRestart,
		flush,
		scheduler,
		...options
	}: PlayOptions<E> = {},
) =>
	withBrowser(runSteps(steps, flush), {
		afterRestart: afterRestart && runSteps(afterRestart, flush),
		...options,
		firstRun: mode === "FirstLaunch",
		...(mode === "Hybrid" && { engines: ["Chromium", "WebKit"] as const }),
		runtime: (
			runtime ??
			memoryBrowser({
				storage: afterRestart || storage === "Disk" ? undefined : volatileProfiles,
				...services,
			})
		).pipe(
			Layer.provideMerge(
				scheduler === undefined
					? clockLayer
					: clockLayer.pipe(Layer.provide(Layer.succeed(Scheduler.Scheduler, scheduler))),
			),
		),
	})
