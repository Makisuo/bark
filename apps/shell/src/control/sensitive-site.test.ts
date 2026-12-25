import { Effect } from "effect"
import { expect, it, vi } from "vitest"
import type { Browser } from "../browser.ts"
import type { memoryEngine } from "../engine/portable/memory.ts"
import { type Client, withAgent } from "./test-agent.ts"

/** Hosts agents ask about first, for the name they give themselves, and one they do not. */
const bank = "https://one.mybank.example/"
const otherBank = "https://two.mybank.example/"
const ordinary = "https://ordinary.example/"

/** An agent whose every question is allowed, once the active tab, at `from`, has gone to `to`. */
const whileAskedGoesTo = <E>(
	from: string,
	to: string,
	steps: (tools: {
		readonly agent: Client
		readonly browser: Browser["Service"]
		readonly chromium: ReturnType<typeof memoryEngine>
		readonly go: () => void
		/** The title of each question. */
		readonly asked: ReadonlyArray<string>
	}) => Effect.Effect<void, E>,
) => {
	const asked: Array<string> = []
	let go = () => {}
	return withAgent(
		(agent, browser, _asked, chromium) =>
			Effect.gen(function* () {
				const tab = browser.openTab(from, true, "Today")
				yield* Effect.yieldNow
				const page = browser.contentsOf(tab)!
				go = () => chromium.emit({ _tag: "Commit", id: page.id, url: to })
				yield* steps({ agent, browser, chromium, go: () => go(), asked })
				expect(page.url()).toBe(to)
			}),
		{
			ask: (_window, { message }) =>
				Effect.sync(() => {
					asked.push(message)
					go()
					return 1
				}),
		},
	)
}

const refused = {
	_tag: "Failure",
	failure: { reason: "NotAvailable", message: "The tab went to another site during approval. Try again." },
}

/** What Chromium answers of a page whose focus is in no password or card field. */
const FOCUSED = new Map<string, unknown>([
	["Page.getFrameTree", { frameTree: { frame: { id: "main" } } }],
	["Page.createIsolatedWorld", { executionContextId: 1 }],
	["Runtime.evaluate", { result: { value: { ok: true, sensitive: false, frame: null } } }],
])

it("presses no key on a sensitive site the person was not asked about", () =>
	whileAskedGoesTo(bank, otherBank, ({ agent, chromium, asked }) =>
		Effect.gen(function* () {
			const methods: Array<string> = []
			const answer = chromium.transport.request
			vi.spyOn(chromium.transport, "request").mockImplementation((request) => {
				if (request.op !== "agent" || request.action !== "protocol") return answer(request)
				methods.push(String(request.method))
				return Effect.succeed(FOCUSED.get(String(request.method)) ?? {})
			})
			const result = yield* Effect.result(agent("press", { key: "Enter" }))
			expect(asked).toEqual(["Let an agent use one.mybank.example?"])
			expect(methods).not.toContain("Input.dispatchKeyEvent")
			expect(result).toMatchObject(refused)
		}),
	))

it("runs no action on a sensitive site the person was not asked about", () =>
	whileAskedGoesTo(bank, otherBank, ({ agent, browser, asked }) =>
		Effect.gen(function* () {
			const result = yield* Effect.result(agent("action_run", { id: "ToggleMute" }))
			expect(asked).toEqual(["Let an agent use one.mybank.example?"])
			expect(browser.state().site).toMatchObject({ muted: false })
			expect(result).toMatchObject(refused)
		}),
	))

it("goes on when the tab left the sensitive site for one that needs no question", () =>
	whileAskedGoesTo(bank, ordinary, ({ agent, browser, asked }) =>
		Effect.gen(function* () {
			yield* agent("site_mute", { muted: true })
			expect(asked).toHaveLength(1)
			expect(browser.state().site).toMatchObject({ muted: true })
		}),
	))

it("asks nothing as a tab goes from one ordinary site to another", () =>
	whileAskedGoesTo(ordinary, "https://next.example/", ({ agent, browser, go, asked }) =>
		Effect.gen(function* () {
			yield* agent("site_mute", { muted: true })
			go()
			yield* agent("site_mute", { muted: false })
			expect(asked).toEqual([])
			expect(browser.state().site).toMatchObject({ muted: false })
		}),
	))
