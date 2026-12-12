import { ONE_PASSWORD_MOD, type ModManifest, modCommand, modProblem, parseMod } from "@bark/protocol"
import { Effect, Exit, Result, Scope } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import news from "../../ui/src/mods/news.json"
import weather from "../../ui/src/mods/weather.json"
import { publicFeedAddress } from "./mod-feed.ts"
import { type ModHost, makeModHost, modRows, savedMods } from "./mods.ts"

const sample = (value: typeof weather | typeof news) => Result.getOrThrow(parseMod(JSON.stringify(value)))
const forecast = sample(weather)
const headlines = sample(news)

describe("Bark mod manifests", () => {
	it("renders both starter manifests, including zero and array fields", () => {
		expect(modProblem(forecast)).toBeNull()
		expect(modProblem(headlines)).toBeNull()
		expect(modRows(forecast, { current: { temperature_2m: 0, wind_speed_10m: 15 } })).toEqual([
			{ text: "0 °C · Wind 15 km/h", url: "https://open-meteo.com/" },
		])
		expect(
			modRows(headlines, {
				hits: [
					{ title: "First", url: "https://example.org/" },
					{ title: "Second", url: "javascript:alert(1)" },
				],
			}),
		).toEqual([
			{ text: "First", url: "https://example.org/" },
			{ text: "Second", url: null },
		])
		expect(modRows(forecast, { error: "No weather" })).toEqual([])
	})
	it("accepts standalone widgets and passes only projected feed rows to live widgets", () => {
		const widget = { height: 80, source: 'Bark.root.textContent = "Hi"' }
		const custom = { ...forecast, sidebar: { widget } }
		expect(Result.getOrThrow(parseMod(JSON.stringify(custom)))).toEqual(custom)
		expect(modProblem(custom)).toBeNull()
		expect(modRows(custom)).toEqual([])
		expect(savedMods.read(JSON.stringify([{ manifest: custom, enabled: true }]))).toEqual([
			{ manifest: custom, enabled: true },
		])
		const live = { ...forecast, sidebar: { ...forecast.sidebar, widget } }
		expect(modProblem(live)).toBeNull()
		expect(
			modRows(live, { current: { temperature_2m: 23, wind_speed_10m: 5, other: "ignored" } }),
		).toEqual([{ text: "23 °C · Wind 5 km/h", url: "https://open-meteo.com/" }])
	})
	it("rejects invalid widgets, empty sidebars and feed requests without selected fields", () => {
		const widget = { height: 80, source: "run()" }
		for (const invalid of [
			{ height: 47 },
			{ height: 361 },
			{ height: 78.5 },
			{ source: "" },
			{ source: "x".repeat(32769) },
			{ network: true },
		]) {
			expect(
				Result.isFailure(
					parseMod(JSON.stringify({ ...forecast, sidebar: { widget: { ...widget, ...invalid } } })),
				),
			).toBe(true)
		}
		for (const sidebar of [
			{},
			{ widget: { ...widget, source: "  " } },
			{ widget, source: forecast.sidebar?.source },
		]) {
			expect(modProblem({ ...forecast, sidebar })).toBeTruthy()
		}
		expect(modProblem({ ...ONE_PASSWORD_MOD, sidebar: { widget } })).toBeTruthy()
	})
	it("rejects unknown capabilities, unsupported versions and unreasonable refresh rates", () => {
		for (const manifest of [
			{ ...news, permissions: ["tabs"] },
			{ ...news, manifestVersion: 2 },
			{ ...news, sidebar: { ...news.sidebar, source: { ...news.sidebar.source, minutes: 1 } } },
			{ ...news, sidebar: { ...news.sidebar, rows: [] } },
		])
			expect(Result.isFailure(parseMod(JSON.stringify(manifest)))).toBe(true)
	})
	it("refuses broad script matches and unsafe sources or links", () => {
		expect(modProblem({ ...forecast, content: { host: "co.uk", js: "alert()" } })).toBeTruthy()
		expect(modProblem({ ...forecast, commands: [{ title: "Open", url: "file:///etc" }] })).toBeTruthy()
		for (const url of [
			"https://127.0.0.1/",
			"http://example.org/",
			"https://user:pass@example.org",
			"https://host.local/",
			"https://example.org:8080/",
		]) {
			expect(
				modProblem({
					...forecast,
					sidebar: { rows: [{ text: "Hi" }], source: { url, minutes: 15 } },
				}),
			).toBeTruthy()
		}
		for (const ip of [
			"127.0.0.1",
			"10.0.0.1",
			"172.16.0.1",
			"192.168.1.1",
			"169.254.169.254",
			"::1",
			"100.64.0.1",
		])
			expect(publicFeedAddress(ip)).toBe(false)
		expect(publicFeedAddress("1.1.1.1")).toBe(true)
	})
	it("recovers valid entries independently and never saves feed data", () => {
		const good = { manifest: forecast, enabled: false }
		const text = JSON.stringify([good, { enabled: true, manifest: { ...news, manifestVersion: 2 } }])
		expect(savedMods.readable(text)).toBe("Partial")
		expect(savedMods.read(text)).toEqual([good])
		const withFeed = { ...good, rows: [{ text: "transient", url: null }], status: "Ready" }
		expect(savedMods.read(savedMods.write([withFeed]))).toEqual([good])
		expect(savedMods.write([withFeed])).not.toContain("transient")
	})
})

const live: ModManifest = {
	manifestVersion: 1,
	id: "counter",
	name: "Counter",
	sidebar: { rows: [{ text: "{count}" }], source: { url: "https://example.org/", minutes: 5 } },
}

describe("Bark mod host", () => {
	it("refreshes on schedule, keeps the last good rows, stops on disable and restarts on enable", () =>
		Effect.gen(function* () {
			let calls = 0
			const files: Array<string> = []
			const host = yield* makeModHost({
				initial: [{ manifest: live, enabled: true }],
				publish: () => undefined,
				changed: (_, mods) => files.push(savedMods.write(mods)),
				read: () => Effect.sync(() => (++calls === 2 ? "invalid" : JSON.stringify({ count: calls }))),
			})
			host.start()
			yield* TestClock.adjust("1 second")
			expect(host.find(live.id)?.rows[0]?.text).toBe("1")
			yield* TestClock.adjust("5 minutes")
			expect(host.find(live.id)).toMatchObject({ status: "Failed", rows: [{ text: "1" }] })
			host.refresh(live.id)
			yield* TestClock.adjust("1 second")
			expect(host.find(live.id)).toMatchObject({ status: "Ready", rows: [{ text: "3" }] })
			expect(files).toEqual([])
			host.enable(live.id, false)
			yield* TestClock.adjust("10 minutes")
			expect(calls).toBe(3)
			expect(savedMods.read(files[0])).toEqual([{ manifest: live, enabled: false }])
			host.enable(live.id, true)
			yield* TestClock.adjust("1 second")
			expect(calls).toBe(4)
			host.remove(live.id)
			yield* TestClock.adjust("10 minutes")
			expect(calls).toBe(4)
			expect(host.views()).toEqual([])
		}).pipe(Effect.scoped, Effect.provide(TestClock.layer()), Effect.runPromise))
	it("cancels a replaced feed and stops outstanding work when its profile closes", () =>
		Effect.gen(function* () {
			let stopped = 0
			const scope = yield* Scope.make()
			const host = yield* makeModHost({
				initial: [],
				publish: () => undefined,
				changed: () => undefined,
				read: () =>
					Effect.never.pipe(
						Effect.onInterrupt(() =>
							Effect.sync(() => {
								stopped++
							}),
						),
					),
			}).pipe(Scope.provide(scope))
			host.save(live)
			yield* Effect.yieldNow
			host.save({ ...live, sidebar: { rows: [{ text: "Replacement" }] } })
			yield* Effect.yieldNow
			expect(host.views().map((mod) => mod.rows)).toEqual([[{ text: "Replacement", url: null }]])
			expect(stopped).toBe(1)
			host.save(live)
			yield* Effect.yieldNow
			yield* Scope.close(scope, Exit.void)
			yield* Effect.yieldNow
			expect(stopped).toBe(2)
		}).pipe(Effect.runPromise))
})

describe("multi-view mods", () => {
	const command = { id: "counter", title: "Count", height: 132, keywords: ["log"] }
	const manifest: ModManifest = {
		manifestVersion: 1,
		id: "tracker",
		name: "Tracker",
		ui: {
			source: "start()",
			toolbar: { width: 52 },
			littleArc: { width: 44 },
			newTab: { height: 54 },
			commands: [command],
		},
	}
	it("requires a real view, distinct commands and bounded dimensions", () => {
		expect(modProblem(manifest)).toBeNull()
		for (const ui of [
			{ source: "start()" },
			{ ...manifest.ui, source: " " },
			{ source: "start()", commands: [command, command] },
		]) {
			expect(modProblem({ ...manifest, ui })).toBeTruthy()
		}
		expect(modProblem({ ...ONE_PASSWORD_MOD, ui: manifest.ui })).toBeTruthy()
		expect(modProblem({ ...manifest, sidebar: { widget: { source: "run()", height: 90 } } })).toBeTruthy()
		for (const incorrect of [
			{ toolbar: { width: 113 } },
			{ littleArc: { width: 27 } },
			{ commands: [{ ...command, contextMenu: "all" }] },
			{ newTab: { height: 400 } },
			{ source: "x".repeat(32769) },
		]) {
			expect(
				Result.isFailure(
					parseMod(JSON.stringify({ ...manifest, ui: { ...manifest.ui, ...incorrect } })),
				),
			).toBe(true)
		}
	})
	it("keeps Commands hidden when an update replaces interactive commands with links", () =>
		Effect.gen(function* () {
			const host = yield* makeModHost({
				initial: [{ enabled: true, manifest }],
				publish: () => undefined,
				changed: () => undefined,
			})
			const { id } = manifest
			host.show(id, "commands", false)
			host.save({ ...headlines, id })
			expect(savedMods.read(savedMods.write(host.views()))[0]?.hidden).toEqual(["commands"])
			host.show(id, "commands", true)
			expect(host.find(id)?.hidden).toEqual([])
			host.show(id, "commands", false)
			expect(host.find(id)?.hidden).toEqual(["commands"])
			host.save({ ...forecast, id })
			expect(host.find(id)?.hidden).toBeUndefined()
		}).pipe(Effect.scoped, Effect.runPromise))
	it("binds shared state to an enabled installation and persists only user placements", () =>
		Effect.gen(function* () {
			const files: Array<string> = []
			const make = () =>
				makeModHost({
					initial: [{ enabled: true, manifest }],
					publish: () => undefined,
					changed: (_, mods) => files.push(savedMods.write(mods)),
				})
			const first = yield* make()
			const second = yield* make()
			const id = manifest.id
			const instance = first.find(id)?.instance
			if (!instance) throw new Error("Missing session")
			second.share(id, instance, "3")
			first.share(id, instance, "invalid")
			first.share(id, instance, JSON.stringify("0".repeat(4096)))
			expect(first.find(id)?.shared).toBeUndefined()
			expect(second.find(id)?.shared).toBeUndefined()
			first.share(id, instance, "3")
			expect(files).toEqual([])
			expect(first.find(id)?.shared).toBe("3")
			first.show(id, "toolbar", false)
			first.show(id, "toolbar", false)
			expect(files).toHaveLength(1)
			expect(savedMods.read(files[0])).toEqual([{ manifest, enabled: true, hidden: ["toolbar"] }])
			expect(first.find(id)?.shared).toBe("3")
			expect(modCommand(first.find(id), "counter")).toEqual(command)
			first.show(id, "commands", false)
			expect(modCommand(first.find(id), "counter")).toBeUndefined()
			first.enable(id, false)
			first.enable(id, true)
			first.share(id, instance, "4")
			expect(first.find(id)?.shared).toBeUndefined()
			expect(first.find(id)?.hidden).toEqual(["toolbar", "commands"])
			first.show(id, "commands", true)
			expect(modCommand(first.find(id), "counter")).toEqual(command)
			const fresh = first.find(id)?.instance
			if (!fresh) throw new Error("Missing new session")
			first.save(manifest)
			first.share(id, fresh, "4")
			expect(first.find(id)?.shared).toBeUndefined()
			first.remove(id)
			expect(first.views()).toEqual([])
		}).pipe(Effect.scoped, Effect.runPromise))
	it("keeps session state across code updates while the mod stays on", () =>
		Effect.gen(function* () {
			const host = yield* makeModHost({
				initial: [{ enabled: true, manifest }],
				publish: () => undefined,
				changed: () => undefined,
			})
			const id = manifest.id
			const before = host.find(id)?.instance
			if (!before) throw new Error("Missing session")
			host.share(id, before, "2")
			const update: ModManifest = { ...manifest, ui: { ...manifest.ui, source: "start(2)" } }
			host.save(update)
			const after = host.find(id)
			expect(after?.shared).toBe("2")
			expect(after?.instance).not.toBe(before)
			// Old frames lose the right to write once new code has replaced them.
			host.share(id, before, "3")
			expect(host.find(id)?.shared).toBe("2")
			host.save(update, false)
			host.save(update, true)
			expect(host.find(id)?.shared).toBeUndefined()
			const current = host.find(id)?.instance
			if (!current) throw new Error("Missing session")
			host.share(id, current, "1")
			host.save({ ...update, ui: { source: "start(3)", toolbar: { width: 52 }, state: "profile" } })
			expect(host.find(id)?.shared).toBeUndefined()
		}).pipe(Effect.scoped, Effect.runPromise))
	const persistent: ModManifest = {
		...manifest,
		ui: { source: "start()", toolbar: { width: 52 }, state: "profile" },
	}
	const id = persistent.id
	const installed = { manifest: persistent, enabled: true }
	const options = {
		initial: [installed],
		publish: () => undefined,
		changed: () => undefined,
	}
	const instanceOf = (host: ModHost) => {
		const instance = host.find(id)?.instance
		if (!instance) throw new Error("Missing instance")
		return instance
	}
	it("restores opted-in data with fresh instance IDs and keeps updates local to the same profile", () =>
		Effect.gen(function* () {
			const first = yield* makeModHost(options)
			const other = yield* makeModHost(options)
			const instance = instanceOf(first)
			first.share(id, instance, '{"count":3}')
			first.show(id, "toolbar", false)
			const text = savedMods.write(first.views())
			expect(text).not.toContain(instance)
			expect(text).not.toContain("rows")
			const restored = yield* makeModHost({ ...options, initial: savedMods.read(text) })
			expect(instanceOf(restored)).not.toBe(instance)
			restored.share(id, instance, "4")
			expect(restored.find(id)?.shared).toBe('{"count":3}')
			expect(restored.find(id)?.hidden).toEqual(["toolbar"])
			expect(other.find(id)?.shared).toBeUndefined()
			const previous = instanceOf(restored)
			restored.save({
				...persistent,
				ui: { state: "profile", source: "newCode()", sidebar: { height: 64 } },
			})
			restored.share(id, previous, "5")
			expect(restored.find(id)?.shared).toBe('{"count":3}')
			expect(restored.find(id)?.manifest).not.toHaveProperty("shared")
			restored.enable(id, false)
			const disabled = yield* makeModHost({
				...options,
				initial: savedMods.read(savedMods.write(restored.views())),
			})
			disabled.enable(id, true)
			expect(disabled.find(id)?.shared).toBe('{"count":3}')
			disabled.remove(id)
			expect(savedMods.read(savedMods.write(disabled.views()))).toEqual([])
			disabled.save(persistent)
			expect(disabled.find(id)?.shared).toBeUndefined()
		}).pipe(Effect.scoped, Effect.runPromise))
	it("never promotes session data to persistent storage or restores values after opting out", () =>
		Effect.gen(function* () {
			const host = yield* makeModHost(options)
			host.share(id, instanceOf(host), "1")
			host.save(manifest)
			expect(host.find(id)?.shared).toBeUndefined()
			host.share(id, instanceOf(host), "2")
			expect(savedMods.read(savedMods.write(host.views()))).toEqual([{ manifest, enabled: true }])
			host.save(persistent)
			expect(host.find(id)?.shared).toBeUndefined()
			expect(savedMods.read(JSON.stringify([{ manifest, enabled: true, shared: "2" }]))).toEqual([
				{ manifest, enabled: true },
			])
		}).pipe(Effect.scoped, Effect.runPromise))
	it("discards damaged or oversized data without losing the installation", () => {
		for (const shared of ["{", null, { wrong: 1 }, JSON.stringify("a".repeat(4095))]) {
			expect(savedMods.read(JSON.stringify([{ ...installed, shared }]))).toEqual([installed])
		}
		const full = { ...installed, shared: JSON.stringify("a".repeat(4094)) }
		expect(savedMods.read(savedMods.write([full]))).toEqual([full])
	})
	it("coalesces rapid writes, flushes pending state at quit and never revives a removed mod", () =>
		Effect.gen(function* () {
			const files: Array<string> = []
			const storage = {
				save: (text: string) =>
					Effect.sync(() => {
						files.push(text)
						return true
					}),
				saveNow: (text: string) => {
					files.push(text)
				},
			}
			const host = yield* makeModHost({ ...options, storage })
			const instance = instanceOf(host)
			host.share(id, instance, "1")
			host.share(id, instance, "2")
			expect(files).toEqual([])
			yield* TestClock.adjust("1 second")
			expect(files).toHaveLength(1)
			expect(savedMods.read(files[0])[0]?.shared).toBe("2")
			host.share(id, instance, "3")
			host.flush()
			host.flush()
			yield* TestClock.adjust("1 second")
			expect(files).toHaveLength(2)
			expect(savedMods.read(files[1])[0]?.shared).toBe("3")
			host.share(id, instance, "4")
			host.remove(id)
			yield* TestClock.adjust("1 second")
			expect(files).toHaveLength(3)
			expect(savedMods.read(files[2])).toEqual([])
		}).pipe(Effect.scoped, Effect.provide(TestClock.layer()), Effect.runPromise))
	it("flushes the newest value when an earlier write is still in flight", () =>
		Effect.gen(function* () {
			const writes: Array<string> = []
			const host = yield* makeModHost({
				...options,
				storage: {
					save: () => Effect.sleep("2 seconds").pipe(Effect.as(true)),
					saveNow: (text) => {
						writes.push(text)
					},
				},
			})
			host.share(id, instanceOf(host), "1")
			yield* TestClock.adjust("1 second")
			host.share(id, instanceOf(host), "2")
			yield* TestClock.adjust("1 second")
			host.flush()
			expect(savedMods.read(writes[0])[0]?.shared).toBe("2")
			yield* TestClock.adjust("5 seconds")
			host.flush()
			expect(writes).toHaveLength(1)
		}).pipe(Effect.scoped, Effect.provide(TestClock.layer()), Effect.runPromise))
})
