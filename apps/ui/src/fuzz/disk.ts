/**
 * The files of the model fuzzer's browser. They are kept in memory as `volatileProfiles` keeps them, but a
 * new profile's directory, its look for extensions, a picture or a deleted file still goes to the real disk,
 * whose answer comes when the machine gives it and not when the test's clock says. A step that asked for one
 * (New Profile) then ended before or after its check by chance, and one seed gave two results. So every
 * request is counted, and so is every turn the browser's fibers wait for: a step waits for the answers it
 * asked for and for the browser to have gone on from them (`landed`).
 */
import { type Duration, Effect, Layer, Scheduler } from "effect"
import { TestClock } from "effect/testing"
import { TestHost } from "@effect/ui/testing"
import { readyThrough, volatileProfiles } from "../../../shell/src/engine/portable/test-browser.ts"
import { Storage } from "../../../shell/src/storage.ts"

/** How long, in milliseconds of real time, the disk may take over what a step asked of it. */
const PATIENCE = 20_000

/** Keeps the fiber busy that long in real time, going to the back of the scheduler's queue at each turn. */
const busyFor = (milliseconds: number) =>
	Effect.suspend(() => {
		const until = performance.now() + milliseconds
		return Effect.whileLoop({
			while: () => performance.now() < until,
			body: () => Effect.yieldNow,
			step: () => {},
		})
	})

/**
 * `latency` holds each request, and each profile's look for its extensions, that long in real time, as a
 * busy disk does, and `afterAnswer` keeps the browser busy that many milliseconds before it goes on from an
 * answer, as a busy machine does.
 */
export const fuzzDisk = ({
	latency,
	afterAnswer,
}: {
	readonly latency?: Duration.Input | undefined
	readonly afterAnswer?: number | undefined
} = {}) => {
	let asked = 0
	let answered = 0
	/** How many requests and answers there were when the browser last came to rest (`rested`). */
	let seen = 0
	/** The turns the browser's fibers have asked for and not had yet, and all they ever asked for. */
	let turns = 0
	let turnsAsked = 0
	const real = new Scheduler.MixedScheduler()
	/** Runs the browser's fibers as the default scheduler does, and counts their turns. */
	const scheduler: Scheduler.Scheduler = {
		executionMode: real.executionMode,
		shouldYield: (fiber) => real.shouldYield(fiber),
		makeDispatcher: () => {
			const dispatcher = real.makeDispatcher()
			return {
				scheduleTask: (task, priority) => {
					turns++
					turnsAsked++
					dispatcher.scheduleTask(() => {
						try {
							task()
						} finally {
							turns--
						}
					}, priority)
				},
				flush: () => dispatcher.flush(),
			}
		},
	}
	/**
	 * Waits until the browser's fibers have no turn to come and a whole round of the event loop, with the
	 * promises and immediates in it, gave them none. It gives up at `deadline`, and while the disk has yet to
	 * answer, which only real time ends.
	 */
	const rested = (deadline: number) =>
		Effect.callback<void>((resume) => {
			let before = -1
			const look = () => {
				const now = asked + answered + turnsAsked
				const still = answered === asked && turns === 0 && now === before
				if (still) seen = asked + answered
				if (still || answered < asked || performance.now() > deadline) return resume(Effect.void)
				before = now
				round = setImmediate(look)
			}
			let round = setImmediate(look)
			return Effect.sync(() => clearImmediate(round))
		})
	const held = <A>(request: Effect.Effect<A>): Effect.Effect<A> =>
		latency === undefined ? request : Effect.andThen(TestClock.withLive(Effect.sleep(latency)), request)
	const counted = <A>(request: Effect.Effect<A>): Effect.Effect<A> =>
		Effect.suspend(() => {
			asked++
			return held(request).pipe(
				Effect.ensuring(Effect.sync(() => void answered++)),
				Effect.tap(() => (afterAnswer === undefined ? Effect.void : busyFor(afterAnswer))),
			)
		})
	return {
		storage: Layer.effect(
			Storage,
			Storage.useSync((files) =>
				Storage.of({
					...files,
					read: (path) => counted(files.read(path)),
					load: (path, readable) => counted(files.load(path, readable)),
					readBytes: (path) => counted(files.readBytes(path)),
					list: (path) => counted(files.list(path)),
					write: (path, data) => counted(files.write(path, data)),
					save: (path, text) => counted(files.save(path, text)),
					append: (path, line) => counted(files.append(path, line)),
					makeDirectory: (path) => counted(files.makeDirectory(path)),
					remove: (path) => counted(files.remove(path)),
					removeDirectory: (path) => counted(files.removeDirectory(path)),
				}),
			),
		).pipe(Layer.provide(volatileProfiles)),
		/**
		 * The engine, whose sessions look for a profile's extensions on the real disk (`Session.ready`) with
		 * file access of their own, not through `Storage`. A new profile saves which it pins only after that, so
		 * the look is a request like any other: uncounted, a step ended before it or a frame after it by chance.
		 */
		engine: readyThrough(counted),
		/** How many requests the browser has made. */
		asked: () => asked,
		scheduler,
		/**
		 * Waits until every request is answered and the browser has gone on from the answers as far as it can:
		 * none of its fibers has a turn to come, and it asked for nothing more. However slow the machine, it is
		 * waited for, and no time passes on the test's clock.
		 */
		landed: Effect.gen(function* () {
			for (const from = performance.now(); asked + answered !== seen || turns > 0;) {
				if (performance.now() - from > PATIENCE)
					return yield* Effect.die(
						new Error(
							answered < asked
								? `${asked - answered} requests to the disk went unanswered`
								: "The browser never came to rest",
						),
					)
				// The disk answers in real time. The browser needs none given to it: it is waited for.
				if (asked + answered !== seen) yield* TestClock.withLive(Effect.sleep(1))
				yield* rested(from + PATIENCE)
				yield* TestHost.settle
			}
		}),
	}
}
