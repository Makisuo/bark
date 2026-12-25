import { Effect, Exit, Scope } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import { makeTimer, type Timer } from "./timers.ts"

/** Runs `test` with a timer and a clock that only moves when told to; `ran` lists what the timer ran. */
const withTimer = (
	test: (
		timer: Timer,
		action: (name: string) => Effect.Effect<void>,
		ran: Array<string>,
	) => Effect.Effect<void>,
) =>
	Effect.gen(function* () {
		const ran: Array<string> = []
		const timer = yield* makeTimer
		yield* test(timer, (name) => Effect.sync(() => void ran.push(name)), ran)
	}).pipe(Effect.scoped, Effect.provide(TestClock.layer()), Effect.runPromise)

describe("makeTimer", () => {
	it("runs the action once its delay has passed, and not before", () =>
		withTimer((timer, action, ran) =>
			Effect.gen(function* () {
				timer.restart("1 second", action("save"))
				yield* TestClock.adjust("999 millis")
				expect(ran).toEqual([])
				yield* TestClock.adjust("1 millis")
				expect(ran).toEqual(["save"])
			}),
		))

	it("restarts the wait: only the last of a burst runs, a delay after it", () =>
		withTimer((timer, action, ran) =>
			Effect.gen(function* () {
				timer.restart("1 second", action("first"))
				yield* TestClock.adjust("600 millis")
				timer.restart("1 second", action("second"))
				yield* TestClock.adjust("600 millis")
				expect(ran).toEqual([])
				yield* TestClock.adjust("400 millis")
				expect(ran).toEqual(["second"])
			}),
		))

	it("starts only when idle: what waits already is kept, and its delay is not pushed back", () =>
		withTimer((timer, action, ran) =>
			Effect.gen(function* () {
				timer.startIfIdle("1 second", action("first"))
				yield* TestClock.adjust("600 millis")
				timer.startIfIdle("1 second", action("second"))
				yield* TestClock.adjust("400 millis")
				expect(ran).toEqual(["first"])
				// Idle again once the action has run.
				timer.startIfIdle("1 second", action("third"))
				yield* TestClock.adjust("1 second")
				expect(ran).toEqual(["first", "third"])
			}),
		))

	it("is idle while its action runs, so the action can start the next wait", () =>
		withTimer((timer, action, ran) =>
			Effect.gen(function* () {
				timer.startIfIdle(
					"1 second",
					Effect.sync(() => timer.startIfIdle("1 second", action("again"))),
				)
				yield* TestClock.adjust("1 second")
				yield* TestClock.adjust("1 second")
				expect(ran).toEqual(["again"])
			}),
		))

	it("drops what waits when cancelled, and can be started again", () =>
		withTimer((timer, action, ran) =>
			Effect.gen(function* () {
				timer.restart("1 second", action("dropped"))
				timer.cancel()
				yield* TestClock.adjust("2 seconds")
				expect(ran).toEqual([])
				timer.restart("1 second", action("kept"))
				yield* TestClock.adjust("1 second")
				expect(ran).toEqual(["kept"])
			}),
		))

	it("lets an action cancel the timer without stopping itself", () =>
		withTimer((timer, _action, ran) =>
			Effect.gen(function* () {
				timer.restart(
					"1 second",
					Effect.sync(() => timer.cancel()).pipe(
						Effect.andThen(Effect.yieldNow),
						Effect.andThen(Effect.sync(() => void ran.push("finished"))),
					),
				)
				yield* TestClock.adjust("1 second")
				expect(ran).toEqual(["finished"])
			}),
		))

	it("drops what waits when its scope closes", async () => {
		const ran: Array<string> = []
		await Effect.gen(function* () {
			yield* Effect.scoped(
				Effect.gen(function* () {
					const timer = yield* makeTimer
					timer.restart(
						"1 second",
						Effect.sync(() => void ran.push("late")),
					)
				}),
			)
			yield* TestClock.adjust("2 seconds")
		}).pipe(Effect.provide(TestClock.layer()), Effect.runPromise)
		expect(ran).toEqual([])
	})

	it("starts nothing once its scope has closed, so a late change keeps no process waiting", () =>
		Effect.gen(function* () {
			const ran: Array<string> = []
			const scope = yield* Scope.make()
			const timer = yield* makeTimer.pipe(Scope.provide(scope))
			yield* Scope.close(scope, Exit.void)
			timer.startIfIdle(
				"30 minutes",
				Effect.sync(() => void ran.push("late")),
			)
			timer.restart(
				"30 minutes",
				Effect.sync(() => void ran.push("later")),
			)
			yield* TestClock.adjust("1 hour")
			expect(ran).toEqual([])
		}).pipe(Effect.provide(TestClock.layer()), Effect.runPromise))
})
