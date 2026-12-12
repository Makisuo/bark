import { Effect, Layer, Schema, Stream, SubscriptionRef } from "effect"
import { expect, it } from "vitest"
import { Host, hostLayer, routes, state, StateError, type Route, type Snapshot } from "./Mod.ts"

const sidebar: Route = { surface: "sidebar", command: "" }
const data = (shared: string | null): Snapshot => ({ shared, rows: [], status: "Ready" })
const sessions = state(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })), 0)

it("decodes the latest snapshot on every read and recovers from missing or incompatible values", () =>
	Effect.gen(function* () {
		const ref = yield* SubscriptionRef.make(data(null))
		const read = sessions.get.pipe(Effect.provide(hostLayer(sidebar, ref, () => Effect.void)))
		for (const shared of [null, '"3"', "null", "5", "0.5", "{"]) {
			yield* SubscriptionRef.set(ref, data(shared))
			expect(yield* read).toBe(0)
		}
		yield* SubscriptionRef.set(ref, data("3"))
		expect(yield* read).toBe(3)
	}).pipe(Effect.runPromise))

it("replays the current count to new views and skips feed refreshes with unchanged state", () =>
	Effect.gen(function* () {
		const ref = yield* SubscriptionRef.make(data("1"))
		const host = hostLayer(sidebar, ref, () => Effect.void)
		const seen: Array<number> = []
		yield* sessions.changes.pipe(
			Stream.take(3),
			Stream.runForEach((count) =>
				Effect.gen(function* () {
					seen.push(count)
					if (count === 1) {
						yield* SubscriptionRef.set<Snapshot>(ref, { ...data("1"), status: "Loading" })
						yield* SubscriptionRef.set(ref, data("2"))
					}
					if (count === 2) yield* SubscriptionRef.set(ref, data(null))
				}),
			),
			Effect.provide(host),
		)
		expect(seen).toEqual([1, 2, 0])
	}).pipe(Effect.runPromise))

it("round-trips transformed schemas on the wire and distinguishes JSON null from no state", () =>
	Effect.gen(function* () {
		const ref = yield* SubscriptionRef.make(data(null))
		const shared = state(Schema.NullOr(Schema.FiniteFromString), 1)
		const host = hostLayer(sidebar, ref, (json) => SubscriptionRef.set(ref, data(json)))
		yield* Effect.gen(function* () {
			expect(yield* shared.get).toBe(1)
			yield* shared.set(3)
			expect((yield* SubscriptionRef.get(ref)).shared).toBe('"3"')
			expect(yield* shared.get).toBe(3)
			yield* shared.set(null)
			expect(yield* shared.get).toBeNull()
		}).pipe(Effect.provide(host))
	}).pipe(Effect.runPromise))

it("rejects invalid and oversized writes before publishing and preserves transport errors", () =>
	Effect.gen(function* () {
		const messages: Array<string> = []
		const text = state(Schema.String, "")
		const ref = yield* SubscriptionRef.make(data(null))
		const host = hostLayer(sidebar, ref, (json) =>
			Effect.sync(() => {
				messages.push(json)
			}),
		)
		yield* Effect.gen(function* () {
			expect((yield* Effect.flip(sessions.set(5))).reason).toBe("Invalid")
			expect((yield* Effect.flip(text.set("a".repeat(4095)))).reason).toBe("TooLarge")
			yield* text.set("a".repeat(4094))
		}).pipe(Effect.provide(host))
		expect(messages).toEqual([JSON.stringify("a".repeat(4094))])
		const unavailable = hostLayer(sidebar, ref, () =>
			Effect.fail(new StateError({ reason: "Unavailable" })),
		)
		expect((yield* sessions.set(2).pipe(Effect.provide(unavailable), Effect.flip)).reason).toBe(
			"Unavailable",
		)
	}).pipe(Effect.runPromise))

it("builds only the active view and releases it on scope close, with command fallback for windows", () =>
	Effect.gen(function* () {
		const events: Array<string> = []
		const view = (name: string) =>
			Layer.effectDiscard(
				Effect.acquireRelease(
					Effect.sync(() => events.push(name)),
					() => Effect.sync(() => events.push("closed")),
				),
			)
		const app = routes({
			sidebar: view("sidebar"),
			commands: { a: view("command"), b: view("b") },
			windows: { a: view("window") },
		})
		const ref = yield* SubscriptionRef.make(data(null))
		const mount = (route: Route) =>
			Layer.build(app).pipe(Effect.provide(hostLayer(route, ref, () => Effect.void)), Effect.scoped)
		yield* mount(sidebar)
		yield* mount({ surface: "command", command: "a" })
		yield* mount({ surface: "window", command: "a" })
		yield* mount({ surface: "window", command: "b" })
		expect((yield* Effect.flip(mount({ surface: "command", command: "constructor" })))._tag).toBe(
			"MissingView",
		)
		expect(events).toEqual(["sidebar", "closed", "command", "closed", "window", "closed", "b", "closed"])
	}).pipe(Effect.runPromise))

it("adapts a host stream to typed UI messages", () =>
	Effect.gen(function* () {
		const stream = sessions.subscribe((count) => ({ count })).stream
		const seen = yield* Stream.runCollect(stream).pipe(
			Effect.provideService(Host, {
				route: sidebar,
				snapshot: Effect.succeed(data(null)),
				publish: () => Effect.void,
				updates: Stream.make(data("3"), data("bad"), data("4")),
			}),
		)
		expect(seen).toEqual([{ count: 3 }, { count: 0 }, { count: 4 }])
	}).pipe(Effect.runPromise))

it("maps command errors to UI messages and relies on the host stream for successful writes", () =>
	Effect.gen(function* () {
		const ref = yield* SubscriptionRef.make(data(null))
		const layer = sessions.layer.pipe(
			Layer.provide(hostLayer(sidebar, ref, (shared) => SubscriptionRef.set(ref, data(shared)))),
		)
		const write = (value: number) =>
			sessions.write(value, ({ reason }) => ({ reason })).effect.pipe(Effect.provide(layer))
		expect(yield* write(6)).toEqual({ reason: "Invalid" })
		expect((yield* SubscriptionRef.get(ref)).shared).toBeNull()
		yield* write(3)
		expect((yield* SubscriptionRef.get(ref)).shared).toBe("3")
	}).pipe(Effect.runPromise))

it("provides each route's own services, including those used only by a named command", () =>
	Effect.gen(function* () {
		const ref = yield* SubscriptionRef.make(data(null))
		const app = routes({
			sidebar: Layer.effectDiscard(sessions.get),
			commands: { log: Layer.effectDiscard(sessions.write(2, ({ reason }) => reason).effect) },
		})
		const host = hostLayer({ surface: "command", command: "log" }, ref, (shared) =>
			SubscriptionRef.set(ref, data(shared)),
		)
		yield* Layer.build(app).pipe(
			Effect.provide(sessions.layer.pipe(Layer.provideMerge(host))),
			Effect.scoped,
		)
		expect((yield* SubscriptionRef.get(ref)).shared).toBe("2")
	}).pipe(Effect.runPromise))
