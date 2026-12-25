/**
 * The files of the model fuzzer's browser. They are kept in memory as `volatileProfiles` keeps them, but a
 * new profile's directory, a picture or a deleted file still goes to the real disk, whose answer comes when
 * the machine gives it and not when the test's clock says. A step that asked for one (New Profile) then ended
 * before or after its check by chance, and one seed gave two results. So every request is counted, and a step
 * waits for those it asked for (`landed`).
 */
import { type Duration, Effect, Layer } from "effect"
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
 * busy disk does, and `afterAnswer` keeps the
 * browser busy that many milliseconds before it goes on from an answer, as a busy machine does.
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
	/** How many requests there were when `landed` last looked. */
	let seen = 0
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
		 * file access of their own, not through `Storage`. A new profile saves which it pins only after that.
		 */
		engine: readyThrough(held),
		/** How many requests the browser has made. */
		asked: () => asked,
		/**
		 * Waits until every request is answered and what the browser did with the answers asked for nothing more.
		 * No time passes on the test's clock. The browser goes on from an answer on its own fibers, which
		 * `TestHost.settle` does not wait for, so an answer that was there at once is given real time too.
		 */
		landed: Effect.gen(function* () {
			for (const from = performance.now(); answered < asked || asked !== seen;) {
				if (performance.now() - from > PATIENCE)
					return yield* Effect.die(
						new Error(`${asked - answered} requests to the disk went unanswered`),
					)
				seen = asked
				yield* TestClock.withLive(Effect.sleep(1))
				yield* TestHost.settle
			}
		}),
	}
}
