import { describe, expect, it } from "vitest"
import { Effect, Layer } from "effect"
import type { memoryEngine } from "../engine/portable/memory.ts"
import { memoryBrowser, withBrowser } from "../engine/portable/test-browser.ts"
import { BlockingLists } from "./content-blocking.ts"

const until = (ready: () => boolean) =>
	Effect.gen(function* () {
		while (!ready()) yield* Effect.sleep(1)
	})

/** The last rules the shell gave the engine's pages. */
const rulesIn = (pages: ReturnType<typeof memoryEngine>) => {
	const last = pages.commands.findLast((each) => each.op === "blocking")
	return last === undefined
		? undefined
		: {
				// SAFETY: the shell sends each list as an array of host names (`ContentRules`).
				blocked: new Set(last.blocked as ReadonlyArray<string>),
				// SAFETY: as above.
				paused: last.paused as ReadonlyArray<string>,
			}
}

describe("content blocking", () => {
	it("gives Chromium the bundled list, counts what each tab's page blocks, and pauses one site", () =>
		withBrowser(
			(browser, _memory, _engine, _root, _desktop, chromium) =>
				Effect.gen(function* () {
					expect(browser.state().contentBlocking).toMatchObject({ enabled: true, updating: false })
					expect(browser.state().contentBlocking.rules).toBeGreaterThan(20_000)
					yield* until(() => rulesIn(chromium) !== undefined)
					expect(rulesIn(chromium)?.blocked.has("doubleclick.net")).toBe(true)

					const id = browser.openTab("https://news.example/story", true, "Today")
					yield* until(() => browser.contentsOf(id)?.url() === "https://news.example/story")
					const page = browser.contentsOf(id)!
					expect(browser.state().site?.blocking).toEqual({
						host: "news.example",
						on: true,
						blocked: 0,
						counted: true,
					})
					for (const url of ["https://ad.doubleclick.net/a.js", "https://ad.doubleclick.net/b.js"])
						chromium.emit({ _tag: "Blocked", id: page.id, url })
					yield* until(() => browser.state().site?.blocking?.blocked === 2)

					// Another tab counts its own.
					const other = browser.openTab("https://other.example/", true, "Today")
					yield* until(() => browser.contentsOf(other)?.url() === "https://other.example/")
					expect(browser.state().site?.blocking?.blocked).toBe(0)
					browser.run({ _tag: "SelectTab", id })
					expect(browser.state().site?.blocking?.blocked).toBe(2)

					browser.run({ _tag: "ToggleSiteBlocking" })
					yield* until(() => rulesIn(chromium)?.paused.includes("news.example") === true)
					expect(browser.state().site?.blocking?.on).toBe(false)
					// The page loads again without blocking, and its count starts over.
					yield* until(() =>
						chromium.commands.some((each) => each.op === "reload" && each.id === page.id),
					)

					browser.run({ _tag: "ToggleSiteBlocking" })
					yield* until(() => rulesIn(chromium)?.paused.length === 0)
					expect(browser.state().site?.blocking?.on).toBe(true)
				}),
			{ engines: ["Chromium"] },
		))

	it("gives no rules while blocking is off, and a downloaded list's rules once it is on", () =>
		withBrowser(
			(browser, _memory, _engine, _root, _desktop, chromium) =>
				Effect.gen(function* () {
					yield* until(() => rulesIn(chromium) !== undefined)
					browser.run({ _tag: "SetContentBlocking", enabled: false })
					yield* until(() => rulesIn(chromium)?.blocked.size === 0)
					expect(browser.state().contentBlocking).toMatchObject({ enabled: false, rules: 0 })

					browser.run({ _tag: "SetContentBlocking", enabled: true })
					browser.run({ _tag: "SetBlockingList", id: "easyprivacy", enabled: true })
					yield* until(() => rulesIn(chromium)?.blocked.has("tracker.example") === true)
					const list = browser
						.state()
						.contentBlocking.subscriptions.find((each) => each.id === "easyprivacy")
					expect(list).toMatchObject({ enabled: true, rules: 1, failed: false })
					expect(list?.updatedAt).not.toBeNull()
				}),
			{
				engines: ["Chromium"],
				runtime: memoryBrowser({
					blockingLists: Layer.succeed(BlockingLists, {
						fetch: () => Effect.succeedSome("! a list\n||tracker.example^\n"),
					}),
				}),
			},
		))
})
