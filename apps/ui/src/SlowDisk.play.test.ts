/** The Play harness itself, on a machine whose disk is busy. */
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { memoryBrowser, volatileProfiles } from "../../shell/src/engine/portable/test-browser.ts"
import { Storage } from "../../shell/src/storage.ts"
import { publishUntil, withBrowserPlay } from "./test-browser-play.ts"

/** New directories take a third of a second of real time to make, as on a CI runner under load. */
const busyDisk = Layer.effect(
	Storage,
	Storage.useSync((files) =>
		Storage.of({
			...files,
			makeDirectory: (path) =>
				Effect.andThen(TestClock.withLive(Effect.sleep("330 millis")), files.makeDirectory(path)),
		}),
	),
).pipe(Layer.provide(volatileProfiles))

it("waits for a new profile whose directory the disk is slow to make", () =>
	withBrowserPlay(
		(_views, browser) =>
			Effect.gen(function* () {
				browser.runUserAction("NewProfile", "Ui")
				yield* publishUntil("the second profile", () => browser.state().profiles.length === 2)
				expect(browser.state().profiles).toHaveLength(2)
			}),
		"Memory",
		{ runtime: memoryBrowser({ storage: busyDisk }) },
	))
