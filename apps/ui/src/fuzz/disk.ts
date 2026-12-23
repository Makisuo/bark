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
import { volatileProfiles } from "../../../shell/src/engine/portable/test-browser.ts"
import { Storage } from "../../../shell/src/storage.ts"

/** How long, in milliseconds of real time, the disk may take over what a step asked of it. */
const PATIENCE = 20_000

/** `latency` holds each request that long in real time, as a busy machine does. */
export const fuzzDisk = (latency?: Duration.Input) => {
	let asked = 0
	let answered = 0
	/** How many requests there were when `landed` last looked. */
	let seen = 0
	const counted = <A>(request: Effect.Effect<A>): Effect.Effect<A> =>
		Effect.suspend(() => {
			asked++
			return (
				latency === undefined
					? request
					: Effect.andThen(TestClock.withLive(Effect.sleep(latency)), request)
			).pipe(Effect.ensuring(Effect.sync(() => void answered++)))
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
