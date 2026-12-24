import { BrowserUpdate, ShellCommand, TabId } from "@bark/protocol"
import { Deferred, Effect, Fiber, Schema, Stream } from "effect"
import { expect, it } from "vitest"
import { bridgeFrom, ShellBridge, type DocumentChannels } from "./ShellBridge.ts"
import { testBrowser, testShell, TestShell } from "./test-shell.ts"

it("requests a single snapshot after a revision gap and releases the state listener", () =>
	Effect.gen(function* () {
		const subscribed = yield* Deferred.make<Parameters<DocumentChannels["onState"]>[0]>()
		const connected = yield* Deferred.make<void>()
		let ready = 0
		let stopped = 0
		const bridge = bridgeFrom({
			onState: (receive) => {
				Deferred.doneUnsafe(subscribed, Effect.succeed(receive))
				return () => {
					stopped++
				}
			},
			ready: () => {
				ready++
				Deferred.doneUnsafe(connected, Effect.void)
			},
			onHistory: () => () => {},
			send: () => {},
		})
		const seen = yield* bridge.states.pipe(Stream.take(3), Stream.runCollect, Effect.forkScoped)
		const receive = yield* Deferred.await(subscribed)
		yield* Deferred.await(connected)
		const encode = Schema.encodeEffect(BrowserUpdate)
		expect(ready).toBe(1)
		receive(yield* encode({ _tag: "Snapshot", revision: 1, state: testBrowser }))
		receive(yield* encode({ _tag: "Changes", revision: 3, fields: { sidebarVisible: false }, tabs: [] }))
		receive({ malformed: true })
		expect(ready).toBe(2)
		receive(
			yield* encode({ _tag: "Snapshot", revision: 1, state: { ...testBrowser, sidebarWidth: 300 } }),
		)
		receive(yield* encode({ _tag: "Changes", revision: 2, fields: { sidebarVisible: false }, tabs: [] }))
		expect((yield* Fiber.join(seen)).map((state) => [state.sidebarWidth, state.sidebarVisible])).toEqual([
			[260, true],
			[300, true],
			[300, false],
		])
		expect(stopped).toBe(1)
	}).pipe(Effect.scoped, Effect.timeout("2 seconds"), Effect.runPromise))

it("isolates command logs across builds of the same layer and records immediate selections in order", () => {
	const layer = testShell()
	const play = Effect.gen(function* () {
		const shell = yield* TestShell
		const bridge = yield* ShellBridge
		const select = ShellCommand.cases.SelectTab.make({ id: TabId.make("1") })
		const close = ShellCommand.cases.CloseOverlay.make({})
		expect(shell.sent).toEqual([])
		bridge.sendNow(select)
		expect(shell.sent).toEqual([select])
		yield* bridge.send(close)
		expect(shell.sent).toEqual([select, close])
	}).pipe(Effect.provide(layer))
	return Effect.runPromise(Effect.andThen(play, play))
})

it("statesWhen skips idle updates while closed and delivers active plus closing transitions", () =>
	Effect.gen(function* () {
		const subscribed = yield* Deferred.make<Parameters<DocumentChannels["onState"]>[0]>()
		const bridge = bridgeFrom({
			onState: (receive) => {
				Deferred.doneUnsafe(subscribed, Effect.succeed(receive))
				return () => {}
			},
			ready: () => {},
			onHistory: () => () => {},
			send: () => {},
		})
		const seen = yield* bridge
			.statesWhen((state) => state.sidebarVisible === false)
			.pipe(Stream.take(3), Stream.runCollect, Effect.forkScoped)
		const receive = yield* Deferred.await(subscribed)
		const encode = Schema.encodeEffect(BrowserUpdate)
		// Closed updates before activation are ignored.
		receive(
			yield* encode({ _tag: "Snapshot", revision: 1, state: { ...testBrowser, sidebarWidth: 260 } }),
		)
		receive(yield* encode({ _tag: "Changes", revision: 2, fields: { sidebarWidth: 280 }, tabs: [] }))
		// Active transitions and updates are delivered.
		receive(
			yield* encode({
				_tag: "Changes",
				revision: 3,
				fields: { sidebarVisible: false, sidebarWidth: 290 },
				tabs: [],
			}),
		)
		receive(yield* encode({ _tag: "Changes", revision: 4, fields: { sidebarWidth: 300 }, tabs: [] }))
		// Closing transition is delivered once so exit animations can run.
		receive(
			yield* encode({
				_tag: "Changes",
				revision: 5,
				fields: { sidebarVisible: true, sidebarWidth: 310 },
				tabs: [],
			}),
		)
		expect((yield* Fiber.join(seen)).map((state) => [state.sidebarVisible, state.sidebarWidth])).toEqual([
			[false, 290],
			[false, 300],
			[true, 310],
		])
	}).pipe(Effect.scoped, Effect.timeout("2 seconds"), Effect.runPromise))

it("puts the history together from its changes, and asks for a whole one after a gap", () =>
	Effect.gen(function* () {
		const subscribed = yield* Deferred.make<Parameters<DocumentChannels["onHistory"]>[0]>()
		let ready = 0
		const bridge = bridgeFrom({
			onState: () => () => {},
			ready: () => {
				ready++
			},
			onHistory: (receive) => {
				Deferred.doneUnsafe(subscribed, Effect.succeed(receive))
				return () => {}
			},
			send: () => {},
		})
		const seen = yield* bridge.histories.pipe(Stream.take(3), Stream.runCollect, Effect.forkScoped)
		const receive = yield* Deferred.await(subscribed)
		const page = (name: string) => ({
			url: `https://${name}.example/`,
			title: name,
			favicon: null,
			lastVisit: 1,
		})
		receive([page("a"), page("b")])
		receive({ revision: 1, parts: [[page("c")], { from: 0, count: 2 }] })
		expect(ready).toBe(0)
		// The second change never came.
		receive({ revision: 3, parts: [{ from: 0, count: 1 }] })
		expect(ready).toBe(1)
		receive([page("d")])
		const histories = (yield* Fiber.join(seen)).map((history) => history.map(({ title }) => title))
		expect(histories).toEqual([["a", "b"], ["c", "a", "b"], ["d"]])
	}).pipe(Effect.scoped, Effect.timeout("2 seconds"), Effect.runPromise))
