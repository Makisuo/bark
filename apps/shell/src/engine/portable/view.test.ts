import { describe, expect, it } from "vitest"
import { Effect, Fiber, Stream } from "effect"
import { PageEvent } from "@bark/engine"
import { memoryEngine } from "./memory.ts"
import type { Command, Event } from "./transport.ts"
import { makeView } from "./view.ts"

const A = "https://a.example/"
const B = "https://a.example/b"
const C = "https://a.example/c"

/** A web page's view on a memory host, with what it sent the host. */
const opened = (keepsPages = false, id = 1) => {
	const memory = memoryEngine()
	const view = makeView(
		{ ...memory.transport, keepsPages },
		id,
		"default",
		() => {},
		() => {},
	)
	view.receive({ _tag: "Ready", id })
	const hear = (...heard: ReadonlyArray<Event>) => heard.forEach(view.receive)
	/** A document loads at `url`, the page having got there as `entry` says. */
	const lands = (url: string, title: string, entry?: "Push" | "Replace" | "Move", by?: number) =>
		hear(
			{ _tag: "Start", id },
			{ _tag: "Commit", id, url, entry, by },
			{ _tag: "Finish", id },
			{ _tag: "Title", id, title },
		)
	const sent = (op: Command["op"]) => memory.commands.filter((each) => each.op === op)
	return { page: view.view.page, hear, lands, sent }
}

/** A page that went through `A`, `B` and `C` by itself. */
const walked = (keepsPages = false) => {
	const view = opened(keepsPages)
	view.lands(A, "a", "Push")
	view.lands(B, "b", "Push")
	view.lands(C, "c", "Push")
	return view
}

describe("A portable view's history", () => {
	it("follows a page that goes back and forward by itself", () => {
		const { page, lands } = walked()
		lands(B, "b", "Move", -1)
		expect(page.history()).toEqual({
			index: 1,
			entries: [
				{ url: A, title: "a" },
				{ url: B, title: "b" },
				{ url: C, title: "c" },
			],
		})
		expect([page.canGoBack(), page.canGoForward()]).toEqual([true, true])
		lands(A, "a", "Move", -1)
		expect([page.history().index, page.canGoBack()]).toEqual([0, false])
		lands(C, "c", "Move", 2)
		expect([page.history().index, page.canGoForward()]).toEqual([2, false])
	})

	it("drops what was ahead when the page goes somewhere new, and rewrites the entry it replaces", () => {
		const { page, lands } = walked()
		lands(A, "a", "Move", -2)
		lands("https://b.example/", "other", "Push")
		expect(page.history()).toEqual({
			index: 1,
			entries: [
				{ url: A, title: "a" },
				{ url: "https://b.example/", title: "other" },
			],
		})
		lands("https://b.example/landed", "landed", "Replace")
		expect(page.history().entries).toEqual([
			{ url: A, title: "a" },
			{ url: "https://b.example/landed", title: "landed" },
		])
	})

	it("takes a title of nothing but white space for none", () => {
		const { page, lands } = walked()
		lands("https://b.example/", " \u00a0\t", "Push")
		expect(page.title()).toBe("")
		expect(page.history().entries.at(-1)).toEqual({ url: "https://b.example/", title: "" })
		lands("https://b.example/1", "\u200b\u3164", "Push")
		expect(page.title()).toBe("")
		lands("https://b.example/2", " Two ", "Push")
		expect(page.title()).toBe(" Two ")
	})

	it("stops at its end when the host moves further than it has entries", () => {
		const { page, lands } = walked()
		lands(A, "a", "Move", -5)
		expect(page.history().index).toBe(0)
		lands(C, "c", "Move", 9)
		expect(page.history().index).toBe(2)
	})

	it("puts the page where the shell sent it, whatever the host calls the step", () => {
		const { page, lands, sent } = walked()
		page.goBack()
		expect(sent("navigate").at(-1)).toEqual({ op: "navigate", id: 1, url: B, offset: -1 })
		// A host with no entry there loads the address as a new one.
		lands(B, "b", "Push")
		expect(page.history().index).toBe(1)
		expect(page.history().entries).toHaveLength(3)
	})

	it("gives each entry a document adds its own place, and names it as the document", () => {
		const { page, hear } = walked()
		hear({ _tag: "InPage", id: 1, url: C + "?step=1", entry: "Push" })
		hear({ _tag: "InPage", id: 1, url: C + "?step=2", entry: "Replace" })
		expect(page.url()).toBe(C + "?step=2")
		expect(page.history().index).toBe(3)
		expect(page.history().entries.slice(2)).toEqual([
			{ url: C, title: "c" },
			{ url: C + "?step=2", title: "c" },
		])
		hear({ _tag: "InPage", id: 1, url: C, entry: "Move", by: -1 })
		expect([page.url(), page.history().index, page.canGoForward()]).toEqual([C, 2, true])
	})

	it("ends the load of a Back that stays in the document, which no load follows", () =>
		Effect.gen(function* () {
			const { page, hear } = walked()
			hear({ _tag: "InPage", id: 1, url: C + "#top", entry: "Push" })
			const heard = yield* Effect.forkChild(Stream.runCollect(page.events))
			yield* Effect.yieldNow
			page.goBack()
			expect(page.isLoading()).toBe(true)
			hear({ _tag: "InPage", id: 1, url: C, entry: "Move", by: -1 })
			expect([page.isLoading(), page.history().index, page.url()]).toEqual([false, 2, C])
			page.close()
			expect((yield* Fiber.join(heard)).map((each) => each._tag)).toEqual([
				"NavigatedInPage",
				"StoppedLoading",
				"Destroyed",
			])
		}).pipe(Effect.runPromise))

	it("ends a load the shell sent to a place in the document, which no load follows", () =>
		Effect.gen(function* () {
			const { page, hear } = walked()
			const waited = yield* Effect.forkChild(page.loadAndWait(C + "#a"))
			yield* Effect.yieldNow
			expect(page.isLoading()).toBe(true)
			hear({ _tag: "InPage", id: 1, url: C + "#a", entry: "Push" })
			yield* Fiber.join(waited)
			expect([page.isLoading(), page.url(), page.history().index]).toEqual([false, C + "#a", 3])
			// One whose host cannot say how is ended the same way.
			page.load(C + "#b")
			hear({ _tag: "InPage", id: 1, url: C + "#b" })
			expect([page.isLoading(), page.url()]).toEqual([false, C + "#b"])
		}).pipe(Effect.runPromise))

	it("leaves a load the host started to its own end, whatever the page does meanwhile", () => {
		const { page, hear } = walked()
		page.load(A)
		hear({ _tag: "Start", id: 1 }, { _tag: "InPage", id: 1, url: C + "#late", entry: "Replace" })
		expect(page.isLoading()).toBe(true)
		hear({ _tag: "Commit", id: 1, url: A, entry: "Push" }, { _tag: "Finish", id: 1 })
		expect(page.isLoading()).toBe(false)
	})

	it("still takes a host that cannot say how the address changed as rewriting it in place", () => {
		const { page, hear } = walked()
		hear({ _tag: "InPage", id: 1, url: C + "#2" })
		expect(page.history().index).toBe(2)
		expect(page.history().entries[2]).toEqual({ url: C + "#2", title: "c" })
	})
})

describe("A page its host keeps", () => {
	it("is named on the entry it shows, and asked back for when that history is restored", () => {
		const closing = walked(true)
		closing.lands(B, "b", "Move", -1)
		const saved = closing.page.history()
		expect(saved.entries.map((each) => each.state)).toEqual([undefined, "portable:1", undefined])
		// The same reading again is the same value, so nothing that compares histories sees a change.
		expect(closing.page.history()).toBe(saved)
		const next = opened(true, 2)
		next.page.restore(saved)
		expect(next.sent("navigate")).toEqual([{ op: "navigate", id: 2, url: B, offset: 0, state: "1" }])
		next.lands(B, "b", "Move", 0)
		expect(next.page.history().entries.map((each) => each.state)).toEqual([
			undefined,
			"portable:2",
			undefined,
		])
		expect(next.page.history().entries.map((each) => each.url)).toEqual([A, B, C])
	})

	it("is not named by a host that keeps none, nor asked for by another engine's state", () => {
		const plain = walked()
		expect(plain.page.history().entries.every((each) => each.state === undefined)).toBe(true)
		const next = opened(true, 2)
		next.page.restore({ index: 0, entries: [{ url: A, title: "a", state: "chromium-page-state" }] })
		expect(next.sent("navigate")).toEqual([{ op: "navigate", id: 2, url: A, offset: 0 }])
	})
})

describe("A portable view's scripts", () => {
	it("run as a click as an expression whose promise is waited for, and otherwise as given", () =>
		Effect.gen(function* () {
			const memory = memoryEngine()
			const asked: Array<unknown> = []
			const view = makeView(
				{
					...memory.transport,
					request: (request) => {
						asked.push(request)
						return Effect.succeed("Entered")
					},
				},
				1,
				"default",
				() => {},
				() => {},
			)
			view.receive({ _tag: "Ready", id: 1 })
			const [frame] = view.view.page.frames()
			if (frame === undefined) return expect(frame).toBeDefined()
			expect(yield* frame.run("(() => 1)();\n", true)).toBe("Entered")
			yield* view.view.page.run("let a = 1;")
			expect(asked).toEqual([
				{ op: "script", id: 1, code: "(() => 1)()", world: undefined, gesture: true },
				{ op: "script", id: 1, code: "let a = 1;", world: undefined },
			])
			view.view.page.close()
		}).pipe(Effect.runPromise))
})

it("distinguishes toggling Developer Tools from inspecting a point on the page", () => {
	const { page, sent, hear } = opened()
	page.openDevTools()
	expect(page.isDevToolsOpen()).toBe(false)
	hear({ _tag: "Inspector", id: 1, value: true })
	page.inspectElement(32, 48)
	expect(page.isDevToolsOpen()).toBe(true)
	hear({ _tag: "Inspector", id: 1, value: false })
	expect(page.isDevToolsOpen()).toBe(false)
	expect(sent("devtools")).toEqual([
		{ op: "devtools", id: 1 },
		{ op: "devtools", id: 1, inspect: { x: 32, y: 48 } },
	])
	page.close()
})

describe("A portable view's icon", () => {
	it("is taken away when the host says the page has none", () =>
		Effect.gen(function* () {
			const { page, hear } = opened()
			const heard = yield* Effect.forkChild(Stream.runCollect(page.events))
			yield* Effect.yieldNow
			hear(
				{ _tag: "Favicon", id: 1, icon: "data:image/png;base64,AA==" },
				{ _tag: "Favicon", id: 1, icon: "" },
			)
			page.close()
			expect((yield* Fiber.join(heard)).filter((each) => each._tag === "FaviconsChanged")).toEqual([
				PageEvent.FaviconsChanged({ favicons: ["data:image/png;base64,AA=="] }),
				PageEvent.FaviconsChanged({ favicons: [] }),
			])
		}).pipe(Effect.runPromise))
})

describe("A portable view's full screen", () => {
	it("is its element's, said once each way, and ends with its renderer", () =>
		Effect.gen(function* () {
			const { page, hear } = opened()
			const heard = yield* Effect.forkChild(Stream.runCollect(page.events))
			yield* Effect.yieldNow
			hear(
				{ _tag: "FullScreen", id: 1, value: true },
				{ _tag: "FullScreen", id: 1, value: true },
				{ _tag: "FullScreen", id: 1, value: false },
				{ _tag: "FullScreen", id: 1, value: true },
				{ _tag: "Crash", id: 1 },
			)
			page.close()
			const screens = (yield* Fiber.join(heard)).filter(
				(each) => each._tag === "EnteredFullScreen" || each._tag === "LeftFullScreen",
			)
			expect(screens).toEqual([
				PageEvent.EnteredFullScreen(),
				PageEvent.LeftFullScreen(),
				PageEvent.EnteredFullScreen(),
				PageEvent.LeftFullScreen(),
			])
		}).pipe(Effect.runPromise))
})

describe("A portable view whose load is coming", () => {
	it("is loading from when the load is said to come until it ends", () => {
		const { page, hear, sent } = opened()
		const send = page.expectLoad()
		expect(page.isLoading()).toBe(true)
		// The empty document the page was made with ended: the load that is coming has not.
		hear({ _tag: "Finish", id: 1 })
		expect(page.isLoading()).toBe(true)
		send(() => page.load(A))
		expect(sent("navigate").map((each) => each.op === "navigate" && each.url)).toEqual([A])
		hear({ _tag: "Start", id: 1 }, { _tag: "Commit", id: 1, url: A, entry: "Push" })
		expect(page.isLoading()).toBe(true)
		hear({ _tag: "Finish", id: 1 })
		expect(page.isLoading()).toBe(false)
	})

	it("is not taken from where it went meanwhile, by the shell or by itself", () => {
		const shell = opened()
		const late = shell.page.expectLoad()
		shell.page.load(B)
		late(() => shell.page.load(A))
		expect(shell.sent("navigate").map((each) => each.op === "navigate" && each.url)).toEqual([B])

		const itself = opened()
		const later = itself.page.expectLoad()
		itself.lands(B, "b", "Push")
		later(() => itself.page.load(A))
		expect(itself.sent("navigate")).toEqual([])
	})

	it("is done loading when its owner lets the load go", () => {
		const { page, sent } = opened()
		page.expectLoad()(() => {})
		expect([page.isLoading(), sent("navigate")]).toEqual([false, []])
	})

	it("goes nowhere once stopped, and says it stopped", () => {
		const { page, sent } = opened()
		const send = page.expectLoad()
		page.stop()
		expect(page.isLoading()).toBe(false)
		send(() => page.load(A))
		expect([sent("navigate"), sent("stop"), page.isLoading()]).toEqual([[], [], false])
	})

	it.each(["reload", "reloadIgnoringCache"] as const)(
		"goes where it was going on %s after a stop, whether or not the load was ready",
		(reload) => {
			const ready = opened()
			const send = ready.page.expectLoad()
			ready.page.stop()
			send(() => ready.page.load(A))
			ready.page[reload]()
			expect(ready.sent("navigate")).toMatchObject([{ url: A }])
			expect([ready.sent("reload"), ready.page.isLoading()]).toEqual([[], true])

			const early = opened()
			const later = early.page.expectLoad()
			early.page.stop()
			early.page[reload]()
			expect([early.sent("reload"), early.page.isLoading()]).toEqual([[], true])
			later(() => early.page.load(A))
			expect(early.sent("navigate")).toMatchObject([{ url: A }])
		},
	)

	it("keeps the load that is coming through a reload", () => {
		const { page, sent } = opened()
		const send = page.expectLoad()
		page.reload()
		expect(sent("reload")).toEqual([])
		send(() => page.load(A))
		expect(sent("navigate")).toMatchObject([{ url: A }])
	})

	it("reloads the page it is on once it went somewhere after a stop", () => {
		const { page, lands, sent } = opened()
		const send = page.expectLoad()
		page.stop()
		send(() => page.load(A))
		lands(B, "b", "Push")
		page.reload()
		expect([sent("navigate"), sent("reload").length]).toEqual([[], 1])
	})

	it("is still on its way after its empty page crashed or failed", () => {
		for (const event of [
			{ _tag: "Crash", id: 1 },
			{ _tag: "Failed", id: 1, message: "Aborted" },
		] satisfies ReadonlyArray<Event>) {
			const { page, hear, sent } = opened()
			const send = page.expectLoad()
			hear(event)
			expect(page.isLoading()).toBe(true)
			send(() => page.load(A))
			expect(sent("navigate")).toMatchObject([{ url: A }])
		}
	})

	it("takes only the last of two loads that are coming", () => {
		const { page, sent } = opened()
		const first = page.expectLoad()
		const second = page.expectLoad()
		first(() => page.load(A))
		expect([sent("navigate"), page.isLoading()]).toEqual([[], true])
		second(() => page.load(B))
		expect(sent("navigate")).toMatchObject([{ url: B }])
	})

	it("goes nowhere once closed", () => {
		const { page, sent } = opened()
		const send = page.expectLoad()
		page.close()
		send(() => page.load(A))
		expect([sent("navigate"), page.isLoading()]).toEqual([[], false])
	})

	it("stays closed when it is reloaded after a stop", () => {
		const { page } = opened()
		page.expectLoad()
		page.stop()
		page.close()
		page.reload()
		expect(page.isLoading()).toBe(false)
	})

	it("stays closed when it is stopped and reloaded after its close", () => {
		const { page } = opened()
		page.expectLoad()
		page.close()
		page.stop()
		page.reload()
		expect(page.isLoading()).toBe(false)
	})

	it("keeps the load that is coming through a forced reload", () => {
		const { page, sent } = opened()
		const send = page.expectLoad()
		page.forceReload()
		send(() => page.load(A))
		expect(sent("navigate")).toMatchObject([{ url: A }])
	})
})
