import type { TabId } from "@bark/protocol"
import { Deferred, Effect, Fiber } from "effect"
import { expect, it, vi } from "vitest"
import type { Browser } from "../browser.ts"
import type { memoryEngine } from "../engine/portable/memory.ts"
import { type Client, withAgent } from "./test-agent.ts"

const asked = "https://asked.example/"
const other = "https://other.example/"

/**
 * An agent with a tab at `from`, whose every question is allowed, but only once the tab has gone to `to`:
 * the person reads about one site while the page moves on.
 */
const whileAskedGoesTo = <E>(
	to: string,
	steps: (tools: {
		readonly agent: Client
		readonly browser: Browser["Service"]
		readonly chromium: ReturnType<typeof memoryEngine>
		readonly tab: TabId
		/** What each question said, under its title. */
		readonly details: ReadonlyArray<string>
	}) => Effect.Effect<void, E>,
	from = asked,
) => {
	const details: Array<string> = []
	let move = () => {}
	return withAgent(
		(agent, browser, _asked, chromium) =>
			Effect.gen(function* () {
				const tab = browser.openTab(from, true, "Today")
				yield* Effect.yieldNow
				const page = browser.contentsOf(tab)!
				expect(page.url()).toBe(from)
				move = () => chromium.emit({ _tag: "Commit", id: page.id, url: to })
				yield* steps({ agent, browser, chromium, tab, details })
				expect(page.url()).toBe(to)
			}),
		{
			ask: (_window, { detail }) =>
				Effect.sync(() => {
					details.push(detail ?? "")
					move()
					return 1
				}),
		},
	)
}

const left = { reason: "NotAvailable", message: "The tab went to another site during approval. Try again." }

it("gives a permission to no site when the tab left the one the person was asked about", () =>
	whileAskedGoesTo(other, ({ agent, browser, tab, details }) =>
		Effect.gen(function* () {
			const result = yield* Effect.result(
				agent("site_permission", { tab, permission: "Camera", setting: "Allow" }),
			)
			expect(details[0]).toContain("For asked.example")
			expect(browser.state().site).toMatchObject({
				origin: "https://other.example",
				permissions: { Camera: "Ask" },
			})
			expect(result).toMatchObject({ _tag: "Failure", failure: left })
		}),
	))

it("clears no site's data when the tab left the one the person was asked about", () =>
	whileAskedGoesTo(other, ({ agent, chromium, tab, details }) =>
		Effect.gen(function* () {
			const result = yield* Effect.result(agent("site_clear_data", { tab }))
			expect(details[0]).toContain("It signs you out of asked.example.")
			// A site whose data was cleared is loaded again.
			expect(chromium.commands.filter(({ op }) => op === "reload")).toEqual([])
			expect(result).toMatchObject({ _tag: "Failure", failure: left })
		}),
	))

it("runs a script in no page when the tab left the one the person was asked about", () =>
	whileAskedGoesTo(other, ({ agent, chromium, tab, details }) =>
		Effect.gen(function* () {
			const ran: Array<string> = []
			chromium.answerScripts(({ code }) => ran.push(code))
			const result = yield* Effect.result(agent("eval", { tab, expression: "document.title" }))
			expect(details[0]).toContain(`On ${asked}`)
			expect(ran).not.toContain("document.title")
			expect(result).toMatchObject({ _tag: "Failure", failure: left })
		}),
	))

/** What Chromium answers of a page whose password field has the focus. */
const PASSWORD_FOCUSED = new Map<string, unknown>([
	["Page.getFrameTree", { frameTree: { frame: { id: "main" } } }],
	["Page.createIsolatedWorld", { executionContextId: 1 }],
	["Runtime.evaluate", { result: { value: { ok: true, sensitive: true, frame: null } } }],
])

it("types into no password field when the tab left the site the person was asked about", () =>
	whileAskedGoesTo(other, ({ agent, chromium, tab, details }) =>
		Effect.gen(function* () {
			const methods: Array<string> = []
			const answer = chromium.transport.request
			vi.spyOn(chromium.transport, "request").mockImplementation((request) => {
				if (request.op !== "agent" || request.action !== "protocol") return answer(request)
				const method = String(request.method)
				methods.push(method)
				return Effect.succeed(PASSWORD_FOCUSED.get(method) ?? {})
			})
			const result = yield* Effect.result(agent("type", { tab, text: "secret" }))
			expect(details[0]).toContain(`On ${asked}`)
			expect(methods).toContain("Runtime.evaluate")
			expect(methods).not.toContain("Input.insertText")
			expect(result).toMatchObject({ _tag: "Failure", failure: left })
		}),
	))

it("tells apart two pages that have no origin", () =>
	whileAskedGoesTo(
		"data:text/html,two",
		({ agent, chromium, tab }) =>
			Effect.gen(function* () {
				const ran: Array<string> = []
				chromium.answerScripts(({ code }) => ran.push(code))
				const result = yield* Effect.result(agent("eval", { tab, expression: "document.title" }))
				expect(ran).not.toContain("document.title")
				expect(result).toMatchObject({ _tag: "Failure", failure: left })
			}),
		"data:text/html,one",
	))

it("names the site the tab is on once its question opens, not when it began to wait for another", () => {
	const details: Array<string> = []
	const opened = Deferred.makeUnsafe<void>()
	const answered = Deferred.makeUnsafe<void>()
	return withAgent(
		(agent, browser, _asked, chromium) =>
			Effect.gen(function* () {
				const first = browser.openTab("https://first.example/", true, "Today")
				const tab = browser.openTab(asked, true, "Today")
				yield* Effect.yieldNow
				const page = browser.contentsOf(tab)!
				chromium.answerScripts(({ code }) => code)
				yield* agent("site_mute", { tab, muted: true })
				const clearing = yield* Effect.forkChild(
					Effect.result(agent("site_clear_data", { tab: first })),
				)
				yield* Deferred.await(opened)
				const running = yield* Effect.forkChild(agent("eval", { tab, expression: "document.title" }))
				// These go the same way as the script's request, after it, up to the question.
				yield* agent("site_mute", { tab, muted: false })
				yield* agent("site_mute", { tab, muted: true })
				chromium.emit({ _tag: "Commit", id: page.id, url: other })
				yield* Deferred.succeed(answered, undefined)
				yield* Fiber.join(clearing)
				yield* Fiber.join(running)
				expect(details).toHaveLength(2)
				expect(details[1]).toContain(`On ${other}`)
			}),
		{
			ask: (_window, { detail }) =>
				Effect.gen(function* () {
					details.push(detail ?? "")
					yield* Deferred.succeed(opened, undefined)
					yield* Deferred.await(answered)
					return 1
				}),
		},
	)
})

it("does as it was allowed when the tab went to another page of the same site meanwhile", () =>
	whileAskedGoesTo(`${asked}next`, ({ agent, browser, chromium, tab }) =>
		Effect.gen(function* () {
			yield* agent("site_permission", { tab, permission: "Camera", setting: "Allow" })
			expect(browser.state().site).toMatchObject({ permissions: { Camera: "Allow" } })
			yield* agent("site_clear_data", { tab })
			expect(chromium.commands.filter(({ op }) => op === "reload")).toHaveLength(1)
		}),
	))
