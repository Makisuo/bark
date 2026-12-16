import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { Deferred, Effect, Layer, Option } from "effect"
import type { memoryEngine } from "../engine/portable/memory.ts"
import { memoryBrowser, withBrowser } from "../engine/portable/test-browser.ts"
import { BlockingLists } from "./content-blocking.ts"

const until = (ready: () => boolean) =>
	Effect.gen(function* () {
		while (!ready()) yield* Effect.sleep(1)
	})

/** A list as its authors publish it: a header, then its rules. */
const listOf = (...rules: ReadonlyArray<string>) => ["! Title: A list", ...rules, ""].join("\n")

/**
 * The last rules the shell gave the engine's pages, with the sites paused in every profile: the last
 * `blocking`, or a `blockingPaused` after it, which changes the paused sites alone.
 */
const rulesIn = (pages: ReturnType<typeof memoryEngine>) => {
	const last = pages.commands.findLast((each) => each.op === "blocking")
	if (last === undefined) return undefined
	const pause = pages.commands.findLast((each) => each.op === "blocking" || each.op === "blockingPaused")
	// SAFETY: the shell sends the paused sites by profile, each an array of sites (`ContentRules`).
	const paused = (pause ?? last).paused as Readonly<Record<string, ReadonlyArray<string>>>
	return {
		// SAFETY: the shell sends each list as an array of host names (`ContentRules`).
		blocked: new Set(last.blocked as ReadonlyArray<string>),
		paused: Object.values(paused).flat(),
		byProfile: paused,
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
						fetch: () => Effect.succeedSome(listOf("||tracker.example^")),
					}),
				}),
			},
		))

	it("keeps a list's copy when its update fails, keeps two lists' downloads apart, and forgets one turned off", () => {
		let online = true
		const easyList = <A extends { readonly id: string }>(subscriptions: ReadonlyArray<A>, id: string) =>
			subscriptions.find((each) => each.id === id)
		return withBrowser(
			(browser, _memory, _engine, _root, _desktop, chromium) =>
				Effect.gen(function* () {
					const lists = () => browser.state().contentBlocking.subscriptions
					// Two turned on at once: each keeps its own download time.
					browser.run({ _tag: "SetBlockingList", id: "easylist", enabled: true })
					browser.run({ _tag: "SetBlockingList", id: "easyprivacy", enabled: true })
					yield* until(
						() =>
							!browser.state().contentBlocking.updating &&
							lists().filter((each) => each.updatedAt !== null).length === 2,
					)
					const fetched = easyList(lists(), "easylist")
					online = false
					browser.run({ _tag: "UpdateBlockingLists" })
					yield* until(() => lists().every((each) => !each.enabled || each.failed))
					expect(easyList(lists(), "easylist")).toMatchObject({ rules: 1, failed: true })
					expect(easyList(lists(), "easylist")).toMatchObject({ updatedAt: fetched?.updatedAt })
					expect(rulesIn(chromium)?.blocked.has("tracker.example")).toBe(true)

					browser.run({ _tag: "SetBlockingList", id: "easylist", enabled: false })
					yield* until(() => easyList(lists(), "easylist")?.rules === null)
					expect(easyList(lists(), "easylist")).toMatchObject({
						rules: null,
						updatedAt: null,
						failed: false,
					})
					// EasyPrivacy's copy still blocks what both lists did.
					expect(rulesIn(chromium)?.blocked.has("tracker.example")).toBe(true)
				}),
			{
				engines: ["Chromium"],
				runtime: memoryBrowser({
					blockingLists: Layer.succeed(BlockingLists, {
						fetch: () =>
							online ? Effect.succeedSome(listOf("||tracker.example^")) : Effect.succeedNone,
					}),
				}),
			},
		)
	})

	it("shows a list turned on while another downloads, and keeps nothing of one turned off mid-download", () => {
		const held = Deferred.makeUnsafe<void>()
		const find = <A extends { readonly id: string }>(subscriptions: ReadonlyArray<A>, id: string) =>
			subscriptions.find((each) => each.id === id)
		return withBrowser(
			(browser, _memory, _engine, _root, _desktop, chromium) =>
				Effect.gen(function* () {
					const lists = () => browser.state().contentBlocking.subscriptions
					browser.run({ _tag: "SetBlockingList", id: "easylist", enabled: true })
					yield* until(() => browser.state().contentBlocking.updating)
					browser.run({ _tag: "SetBlockingList", id: "easyprivacy", enabled: true })
					// On in Settings at once, though EasyList's download holds the next one back.
					yield* until(() => find(lists(), "easyprivacy")?.enabled === true).pipe(
						Effect.timeout("2 seconds"),
					)
					browser.run({ _tag: "SetBlockingList", id: "easylist", enabled: false })
					yield* until(() => find(lists(), "easylist")?.enabled === false)
					yield* Deferred.succeed(held, undefined)
					yield* until(
						() =>
							!browser.state().contentBlocking.updating &&
							find(lists(), "easyprivacy")?.updatedAt !== null,
					)
					expect(find(lists(), "easylist")).toMatchObject({
						enabled: false,
						rules: null,
						updatedAt: null,
					})
					expect(find(lists(), "easyprivacy")).toMatchObject({ enabled: true, rules: 1 })
					expect(rulesIn(chromium)?.blocked.has("easylist.example")).toBe(false)
					expect(rulesIn(chromium)?.blocked.has("easyprivacy.example")).toBe(true)
				}),
			{
				engines: ["Chromium"],
				runtime: memoryBrowser({
					blockingLists: Layer.succeed(BlockingLists, {
						fetch: (url) =>
							url.includes("easylist.txt")
								? Effect.as(Deferred.await(held), Option.some(listOf("||easylist.example^")))
								: Effect.succeedSome(listOf("||easyprivacy.example^")),
					}),
				}),
			},
		)
	})

	it("pauses a site in one profile, with its subdomains, and keeps a Private window's pause out of the file", () =>
		withBrowser(
			(browser, _memory, _engine, _root, desktop, chromium) =>
				Effect.gen(function* () {
					const file = join(desktop.path("userData"), "content-blocking.json")
					const saved = () => (existsSync(file) ? readFileSync(file, "utf8") : "")
					yield* until(() => rulesIn(chromium) !== undefined)
					const id = browser.openTab("https://www.news.example/story", true, "Today")
					yield* until(() => browser.contentsOf(id)?.url() === "https://www.news.example/story")
					browser.run({ _tag: "ToggleSiteBlocking" })
					yield* until(() => rulesIn(chromium)?.paused.includes("news.example") === true)
					yield* until(() => saved().includes("news.example"))
					const [regular] = Object.keys(rulesIn(chromium)?.byProfile ?? {})

					browser.runUserAction("NewPrivateProfile", "Ui")
					yield* until(() => browser.privateOnScreen())
					// A Private tab's page is not the test's to see: its site is.
					browser.openTab("https://live.news.example/", true, "Today")
					yield* until(() => browser.state().site?.blocking?.host === "live.news.example")
					// The other profile's pause is not this one's.
					expect(browser.state().site?.blocking?.on).toBe(true)
					browser.run({ _tag: "ToggleSiteBlocking" })
					yield* until(() => Object.keys(rulesIn(chromium)?.byProfile ?? {}).length === 2)
					expect(browser.state().site?.blocking?.on).toBe(false)
					const privateId = Object.keys(rulesIn(chromium)?.byProfile ?? {}).find(
						(each) => each !== regular,
					)
					expect(rulesIn(chromium)?.byProfile[privateId ?? ""]).toEqual(["news.example"])
					// Only a pause-only update went to the pages: no list or script again.
					expect(chromium.commands.at(-1)?.op).not.toBe("blocking")
					yield* Effect.sleep(50)
					expect(saved()).not.toContain(privateId ?? "missing")
				}),
			{ engines: ["Chromium"] },
		))

	it("keeps a list's copy when a download is no list, and shows it failed", () => {
		let text = listOf("||tracker.example^")
		return withBrowser(
			(browser, _memory, _engine, _root, _desktop, chromium) =>
				Effect.gen(function* () {
					const easyList = () =>
						browser.state().contentBlocking.subscriptions.find((each) => each.id === "easylist")
					browser.run({ _tag: "SetBlockingList", id: "easylist", enabled: true })
					yield* until(() => easyList()?.rules === 1 && !browser.state().contentBlocking.updating)
					// A captive portal's page, then a list without its header that is too short to be one.
					for (const wrong of ["<!doctype html><title>Sign in</title>", "||other.example^\n"]) {
						text = wrong
						browser.run({ _tag: "UpdateBlockingLists" })
						yield* until(() => easyList()?.failed === true)
						expect(easyList()).toMatchObject({ rules: 1 })
						expect(rulesIn(chromium)?.blocked.has("tracker.example")).toBe(true)
						expect(rulesIn(chromium)?.blocked.has("other.example")).toBe(false)
						text = listOf("||tracker.example^")
						browser.run({ _tag: "UpdateBlockingLists" })
						yield* until(() => easyList()?.failed === false)
					}
				}),
			{
				engines: ["Chromium"],
				runtime: memoryBrowser({
					blockingLists: Layer.succeed(BlockingLists, { fetch: () => Effect.succeedSome(text) }),
				}),
			},
		)
	})
})
