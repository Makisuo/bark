import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { Deferred, Effect, Layer, Option } from "effect"
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http"
import type { memoryEngine } from "../engine/portable/memory.ts"
import { memoryBrowser, volatileProfiles, withBrowser } from "../engine/portable/test-browser.ts"
import { Storage } from "../storage.ts"
import { BlockingLists } from "./content-blocking.ts"

const until = (ready: () => boolean) =>
	Effect.gen(function* () {
		while (!ready()) yield* Effect.sleep(1)
	})

/** An existing install that opted out of every download. */
const noSubscriptions = {
	"content-blocking.json": JSON.stringify({ paused: {}, lists: [], fetched: {} }),
}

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
		filters: new Set(String(last.filters).split("\n")),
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

					const full = chromium.commands.filter((each) => each.op === "blocking").length
					browser.run({ _tag: "ToggleSiteBlocking" })
					yield* until(() => rulesIn(chromium)?.paused.includes("news.example") === true)
					expect(browser.state().site?.blocking?.on).toBe(false)
					// The pause alone went to the pages: no list or script again.
					expect(chromium.commands.filter((each) => each.op === "blocking")).toHaveLength(full)
					expect(chromium.commands.findLast((each) => each.op.startsWith("blocking"))?.op).toBe(
						"blockingPaused",
					)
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
					yield* until(() => rulesIn(chromium)?.filters.has("||tracker.example^") === true)
					expect(chromium.commands.findLast((each) => each.op === "blocking")?.documents).toEqual([
						"exempt.example",
					])
					expect(rulesIn(chromium)?.filters.has("/ads/cbr.js$script")).toBe(true)
					expect(rulesIn(chromium)?.filters.has("@@||tracker.example^$image")).toBe(true)
					expect(rulesIn(chromium)?.blocked.has("tracker.example")).toBe(false)
					const list = browser
						.state()
						.contentBlocking.subscriptions.find((each) => each.id === "easyprivacy")
					expect(list).toMatchObject({ enabled: true, rules: 3, failed: false })
					expect(list?.updatedAt).not.toBeNull()
				}),
			{
				engines: ["Chromium"],
				files: noSubscriptions,
				runtime: memoryBrowser({
					blockingLists: Layer.succeed(BlockingLists, {
						fetch: () =>
							Effect.succeedSome(
								listOf(
									"||tracker.example^",
									"/ads/cbr.js$script",
									"@@||tracker.example^$image",
									"@@||exempt.example^$document",
								),
							),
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
					expect(lists().some((list) => list.enabled)).toBe(false)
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
					expect(rulesIn(chromium)?.filters.has("||tracker.example^")).toBe(true)

					browser.run({ _tag: "SetBlockingList", id: "easylist", enabled: false })
					yield* until(() => easyList(lists(), "easylist")?.rules === null)
					expect(easyList(lists(), "easylist")).toMatchObject({
						rules: null,
						updatedAt: null,
						failed: false,
					})
					// EasyPrivacy's copy still blocks what both lists did.
					expect(rulesIn(chromium)?.filters.has("||tracker.example^")).toBe(true)
				}),
			{
				engines: ["Chromium"],
				files: noSubscriptions,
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
					expect(rulesIn(chromium)?.filters.has("||easylist.example^")).toBe(false)
					expect(rulesIn(chromium)?.filters.has("||easyprivacy.example^")).toBe(true)
				}),
			{
				engines: ["Chromium"],
				files: noSubscriptions,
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

	it("shows a list turned off, and gives the pages none of its rules, while its file is still being removed", () => {
		const held = Deferred.makeUnsafe<void>()
		return withBrowser(
			(browser, _memory, _engine, _root, _desktop, chromium) =>
				Effect.gen(function* () {
					const list = () =>
						browser
							.state()
							.contentBlocking.subscriptions.find((each) => each.id === "easyprivacy")
					browser.run({ _tag: "SetBlockingList", id: "easyprivacy", enabled: true })
					yield* until(() => rulesIn(chromium)?.filters.has("||tracker.example^") === true)
					browser.run({ _tag: "SetBlockingList", id: "easyprivacy", enabled: false })
					yield* until(() => list()?.enabled === false).pipe(Effect.timeout("2 seconds"))
					expect(list()).toMatchObject({ rules: null, updatedAt: null })
					expect(rulesIn(chromium)?.filters.has("||tracker.example^")).toBe(false)
				}).pipe(Effect.ensuring(Deferred.succeed(held, undefined))),
			{
				engines: ["Chromium"],
				files: noSubscriptions,
				runtime: memoryBrowser({
					// A disk that takes its time to remove a list's file.
					storage: Layer.effect(
						Storage,
						Storage.useSync((files) =>
							Storage.of({
								...files,
								remove: (path) =>
									path.endsWith("easyprivacy.txt")
										? Effect.andThen(Deferred.await(held), files.remove(path))
										: files.remove(path),
							}),
						),
					).pipe(Layer.provide(volatileProfiles)),
					blockingLists: Layer.succeed(BlockingLists, {
						fetch: () => Effect.succeedSome(listOf("||tracker.example^")),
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
					yield* Effect.sleep(50)
					expect(saved()).not.toContain(privateId ?? "missing")
					// Closing the Private window forgets its pauses; the other profile's stay.
					browser.runUserAction("ClosePrivateProfile", "Ui")
					yield* until(() => Object.keys(rulesIn(chromium)?.byProfile ?? {}).length === 1)
					expect(rulesIn(chromium)?.byProfile[regular ?? ""]).toEqual(["news.example"])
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
						expect(rulesIn(chromium)?.filters.has("||tracker.example^")).toBe(true)
						expect(rulesIn(chromium)?.filters.has("||other.example^")).toBe(false)
						text = listOf("||tracker.example^")
						browser.run({ _tag: "UpdateBlockingLists" })
						yield* until(() => easyList()?.failed === false)
					}
				}),
			{
				engines: ["Chromium"],
				files: noSubscriptions,
				runtime: memoryBrowser({
					blockingLists: Layer.succeed(BlockingLists, { fetch: () => Effect.succeedSome(text) }),
				}),
			},
		)
	})

	it("downloads a list over HTTPS at every redirect, and no more than 20 MB of it", () => {
		const asked: string[] = []
		/** What the fake network answers each address with. */
		const answers = new Map<string, () => Response>([
			["https://lists.example/ok.txt", () => new Response(listOf("||tracker.example^"))],
			[
				"https://lists.example/moved.txt",
				() =>
					new Response(null, {
						status: 302,
						headers: { Location: "https://mirror.example/ok.txt" },
					}),
			],
			["https://mirror.example/ok.txt", () => new Response(listOf("||mirror.example^"))],
			[
				"https://lists.example/clear.txt",
				() =>
					new Response(null, {
						status: 302,
						headers: { Location: "http://mirror.example/ok.txt" },
					}),
			],
			[
				"https://lists.example/loop.txt",
				() => new Response(null, { status: 302, headers: { Location: "/loop.txt" } }),
			],
			[
				"https://lists.example/huge.txt",
				() =>
					new Response(
						new ReadableStream({
							pull: (controller) => controller.enqueue(new Uint8Array(1024 * 1024).fill(33)),
						}),
					),
			],
			["https://lists.example/gone.txt", () => new Response("Not found", { status: 404 })],
			[
				"https://lists.example/broken.txt",
				() => new Response(null, { status: 302, headers: { Location: "https://[" } }),
			],
		])
		/** How each request asked `fetch` to treat a redirect: Bark's own following needs "manual". */
		const redirects = new Set<string | undefined>()
		const network = HttpClient.make((request) =>
			Effect.gen(function* () {
				asked.push(request.url)
				const init = yield* Effect.serviceOption(FetchHttpClient.RequestInit)
				redirects.add(Option.getOrUndefined(init)?.redirect)
				return HttpClientResponse.fromWeb(
					request,
					answers.get(request.url)?.() ?? new Response(listOf("||plain.example^")),
				)
			}),
		)
		return Effect.gen(function* () {
			const lists = yield* BlockingLists
			const text = (url: string) => lists.fetch(url).pipe(Effect.map(Option.getOrUndefined))
			expect(yield* text("https://lists.example/ok.txt")).toContain("||tracker.example^")
			expect(yield* text("https://lists.example/moved.txt")).toContain("||mirror.example^")
			// A redirect to an address in the clear is never followed, nor is a list asked for in the clear.
			expect(yield* text("https://lists.example/clear.txt")).toBeUndefined()
			expect(yield* text("http://lists.example/ok.txt")).toBeUndefined()
			expect(asked.some((each) => each.startsWith("http:"))).toBe(false)
			expect(yield* text("https://lists.example/loop.txt")).toBeUndefined()
			expect(asked.filter((each) => each.endsWith("/loop.txt"))).toHaveLength(6)
			// A body that goes on past 20 MB is given up on, not read to its end.
			expect(yield* text("https://lists.example/huge.txt")).toBeUndefined()
			expect(yield* text("https://lists.example/gone.txt")).toBeUndefined()
			// A redirect to no address fails the download, and the next one goes on.
			expect(yield* text("https://lists.example/broken.txt")).toBeUndefined()
			expect(yield* text("https://lists.example/ok.txt")).toContain("||tracker.example^")
			expect([...redirects]).toEqual(["manual"])
		}).pipe(
			Effect.provide(
				Layer.effect(BlockingLists, BlockingLists.make).pipe(
					Layer.provide(Layer.succeed(HttpClient.HttpClient, network)),
				),
			),
			Effect.runPromise,
		)
	})

	it("gives the bundled list provisionally at launch while the copies are read, then all the lists", () =>
		withBrowser(
			(browser, _memory, _engine, _root, _desktop, chromium) =>
				Effect.gen(function* () {
					const selected = () =>
						browser
							.state()
							.contentBlocking.subscriptions.filter((list) => list.enabled)
							.map((list) => list.id)
					expect(selected()).toEqual(["easylist", "easyprivacy"])
					browser.run({ _tag: "SetBlockingList", id: "easylist", enabled: false })
					yield* until(() => selected().length === 1)
					browser.run({ _tag: "UpdateBlockingLists" })
					yield* until(() => rulesIn(chromium)?.filters.has("||tracker.example^") === true)
				}),
			{
				engines: ["Chromium"],
				runtime: memoryBrowser({
					blockingLists: Layer.succeed(BlockingLists, {
						fetch: () => Effect.succeedSome(listOf("||tracker.example^")),
					}),
				}),
				afterRestart: (browser, _memory, _engine, _root, _desktop, chromium) =>
					Effect.gen(function* () {
						yield* until(() => rulesIn(chromium)?.filters.has("||tracker.example^") === true)
						expect(
							browser
								.state()
								.contentBlocking.subscriptions.filter((list) => list.enabled)
								.map((list) => list.id),
						).toEqual(["easyprivacy"])
						const sent = chromium.commands.filter((each) => each.op === "blocking")
						// The engine keeps what it made for the lists that follow (`ContentRules.provisional`).
						expect(sent[0]).toMatchObject({ provisional: true })
						expect(sent.at(-1)?.provisional).toBeUndefined()
					}),
			},
		))

	it("gives a native side that heard the rules before its first page all of them again with it", () =>
		withBrowser(
			(browser, _memory, _engine, _root, _desktop, chromium) =>
				Effect.gen(function* () {
					const id = browser.openTab("https://news.example/", true, "Today")
					yield* until(() => browser.contentsOf(id) !== undefined)
					const first = chromium.commands.findIndex((each) => each.op === "create")
					const before = chromium.commands.slice(0, first).map((each) => each.op)
					// The rules at launch, then the same rules in full as the first page is made: a pause-only
					// update would tell a side that never heard them nothing.
					expect(before.filter((op) => op === "blocking")).toHaveLength(2)
					expect(before).not.toContain("blockingPaused")
				}),
			{ engines: ["Chromium"] },
		))
})
