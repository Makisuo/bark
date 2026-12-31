import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ExtensionInstallRequest, ExtensionPackage, ExtensionRuntime } from "@bark/engine"
import { Effect, Fiber, Option, Stream } from "effect"
import { TestClock } from "effect/testing"
import { afterEach, describe, expect, it } from "vitest"
import { extensionIdOf } from "./crx.ts"
import { extensionPackages, UPDATE_EVERY, UPDATE_FIRST } from "./extension-packages.ts"
import { newerVersions, updatesUrl } from "./web-store.ts"

const folders: Array<string> = []
afterEach(() => {
	for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true })
})

const KEY = new TextEncoder().encode("reader")
const id = extensionIdOf(KEY)

type Manifest = Readonly<Record<string, unknown>> & { readonly version: string }

/** A profile with the extension at version 1, a store that has `latest`, and an engine that loads it. */
const profile = (
	latest: Manifest,
	options: {
		readonly loads?: (each: ExtensionPackage) => boolean
		readonly busy?: () => boolean
		readonly approve?: (request: ExtensionInstallRequest) => boolean
		readonly borrowed?: boolean
	} = {},
) => {
	const folder = mkdtempSync(join(tmpdir(), "bark-updates-"))
	folders.push(folder)
	const first = join(folder, id, "1_0")
	mkdirSync(first, { recursive: true })
	const key = Buffer.from(KEY).toString("base64")
	writeFileSync(
		join(first, "manifest.json"),
		JSON.stringify({ name: "Reader", version: "1", permissions: ["storage"], key }),
	)
	const checks: Array<ReadonlyArray<{ readonly id: string; readonly version: string }>> = []
	const asked: Array<ExtensionInstallRequest> = []
	let downloads = 0
	let loaded: ExtensionPackage | undefined
	const runtime: ExtensionRuntime = {
		popupDocument: Option.none(),
		activate: () => Effect.void,
		badge: () => undefined,
		changes: Stream.empty,
		popups: Stream.empty,
		sidePanels: Stream.empty,
		sidePanelView: Option.none(),
		tabAdded: () => {},
		tabSelected: () => {},
		tabRemoved: () => {},
		menuItems: () => [],
		retire: () => {},
		borrowed: true,
		busy: () => options.busy?.() ?? false,
		support: (each) => (loaded?.id === each ? "Available" : "Unavailable"),
		runs: (each) => loaded?.path === each.path,
		reconcile: (packages) =>
			Effect.sync(() => {
				const next = packages.find((each) => each.id === id)
				// As Chrome does: a version that does not load leaves the one it has running.
				if (next !== undefined && (options.loads?.(next) ?? true)) loaded = next
			}),
	}
	const { ready, updates, catalog } = extensionPackages(
		{
			folder: options.borrowed === true ? join(folder, "none") : folder,
			borrowed: options.borrowed === true ? folder : undefined,
			preinstall: [],
			approveInstall: (request) =>
				Effect.sync(() => {
					asked.push(request)
					return options.approve?.(request) ?? true
				}),
			runFork: Effect.runFork,
			store: {
				newest: (installed) =>
					Effect.sync(() => {
						checks.push(installed)
						return new Map([[id, latest.version]])
					}),
				download: () =>
					Effect.sync(() => {
						downloads += 1
						return {
							publicKey: KEY,
							manifest: latest,
							entries: [{ name: "worker.js", data: new TextEncoder().encode("1") }],
						}
					}),
			},
		},
		[runtime],
	)
	return {
		ready,
		updates,
		checks,
		asked,
		downloads: () => downloads,
		version: () => catalog.list()[0]?.version,
		loaded: () => loaded?.version,
		folders: () => readdirSync(join(folder, id)).toSorted(),
	}
}

/** Starts the profile and lets its first check for updates run. */
const firstCheck = (made: ReturnType<typeof profile>) =>
	Effect.gen(function* () {
		yield* made.ready
		const running = yield* Effect.forkChild(made.updates)
		yield* TestClock.adjust(UPDATE_FIRST)
		// The files it writes are written for real, past the test's clock.
		yield* TestClock.withLive(Effect.sleep(50))
		return running
	})
const run = <A, E>(effect: Effect.Effect<A, E>) =>
	Effect.runPromise(effect.pipe(Effect.provide(TestClock.layer())))

describe("extension updates", () => {
	it("takes a newer version from the store without a word, and checks again as Chrome does", () =>
		run(
			Effect.gen(function* () {
				const made = profile({ name: "Reader", version: "1.10", permissions: ["storage"] })
				const running = yield* firstCheck(made)
				expect(made.checks).toEqual([[{ id, version: "1" }]])
				expect(made.version()).toBe("1.10")
				expect(made.loaded()).toBe("1.10")
				expect(made.asked).toEqual([])
				// A private profile may still run the old files: they go as Bark next starts.
				expect(made.folders()).toEqual(["1.10_0", "1_0"])
				yield* TestClock.adjust(UPDATE_EVERY)
				yield* TestClock.withLive(Effect.sleep(20))
				expect(made.checks.at(-1)).toEqual([{ id, version: "1.10" }])
				expect(made.downloads()).toBe(1)
				yield* made.ready
				expect(made.folders()).toEqual(["1.10_0"])
				yield* Fiber.interrupt(running)
			}),
		))

	it("asks before an update that can do more, once for each version, and keeps the old one on a no", () =>
		run(
			Effect.gen(function* () {
				const made = profile(
					{ name: "Reader", version: "2", permissions: ["storage", "bookmarks"] },
					{ approve: () => false },
				)
				const running = yield* firstCheck(made)
				expect(made.asked).toMatchObject([
					{ id, name: "Reader", added: ["Read and change your bookmarks"] },
				])
				expect(made.version()).toBe("1")
				expect(made.folders()).toEqual(["1_0"])
				yield* TestClock.adjust(UPDATE_EVERY)
				yield* TestClock.withLive(Effect.sleep(20))
				expect(made.checks).toHaveLength(2)
				expect(made.asked).toHaveLength(1)
				yield* Fiber.interrupt(running)
			}),
		))

	it("keeps the version that runs when no engine loads the new one", () =>
		run(
			Effect.gen(function* () {
				const made = profile(
					{ name: "Reader", version: "2" },
					{ loads: (each) => each.version === "1" },
				)
				const running = yield* firstCheck(made)
				expect(made.downloads()).toBe(1)
				expect(made.version()).toBe("1")
				expect(made.loaded()).toBe("1")
				expect(made.folders()).toEqual(["1_0"])
				yield* Fiber.interrupt(running)
			}),
		))

	it("leaves an extension alone while its popup is open", () =>
		run(
			Effect.gen(function* () {
				let busy = true
				const made = profile({ name: "Reader", version: "2" }, { busy: () => busy })
				const running = yield* firstCheck(made)
				expect(made.version()).toBe("1")
				busy = false
				yield* TestClock.adjust(UPDATE_EVERY)
				yield* TestClock.withLive(Effect.sleep(50))
				expect(made.version()).toBe("2")
				yield* Fiber.interrupt(running)
			}),
		))

	it("updates nothing a private profile borrows", () =>
		run(
			Effect.gen(function* () {
				const made = profile({ name: "Reader", version: "2" }, { borrowed: true })
				const running = yield* firstCheck(made)
				expect(made.checks).toEqual([])
				expect(made.version()).toBe("1")
				yield* Fiber.interrupt(running)
			}),
		))
})

describe("the update service", () => {
	it("is asked about each extension and its version", () => {
		const url = new URL(
			updatesUrl([
				{ id: "abc", version: "1.2" },
				{ id: "def", version: "3" },
			]),
		)
		expect(url.searchParams.get("response")).toBe("updatecheck")
		expect(url.searchParams.getAll("x")).toEqual(["id=abc&v=1.2&uc", "id=def&v=3&uc"])
	})

	it("says which have a newer version, whatever else it says", () => {
		const newer = "a".repeat(32)
		const answer =
			`<?xml version="1.0"?><gupdate protocol="2.0"><daystart elapsed_days="7303"/>` +
			`<app appid="${newer}" cohort="1::" status="ok"><updatecheck codebase="https://x/y.crx" ` +
			`size="9" status="ok" version="2026.1228.1533"/></app>` +
			`<app appid="${"b".repeat(32)}" status="ok"><updatecheck status="noupdate"/></app>` +
			`<app appid="${"c".repeat(32)}" status="error-unknownApplication"/></gupdate>`
		expect([...newerVersions(answer)]).toEqual([[newer, "2026.1228.1533"]])
		expect([...newerVersions("<html>Sign in to the network</html>")]).toEqual([])
	})
})
