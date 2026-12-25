import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, FileSystem } from "effect"
import { TestClock } from "effect/testing"
import { closeSync, existsSync, openSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"
import type { Profile } from "./browser-model.ts"
import { savedHistory } from "./saved.ts"
import { makeSnapshots } from "./snapshots.ts"
import { Storage } from "./storage.ts"
import { makeTabPersistence } from "./tab-persistence.ts"

it("flushes only the named profile's history immediately and atomically, before pending timers", () =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bark-history-" })
		const file = join(dir, savedHistory.name)
		const visit = { url: "https://example.org/", title: "Test", favicon: null, lastVisit: 1 }
		const cache: Pick<Profile, "dir" | "private" | "history"> = { dir, private: false, history: [visit] }
		// SAFETY: registration and history writes only read the profile directory, privacy flag and history.
		const owner = cache as Profile
		const other = { ...owner, private: true }
		const profiles = [owner, other]
		const persistence = yield* makeTabPersistence({
			profiles,
			tabs: new Map(),
			tearingDown: () => false,
			groupOf: () => undefined,
			groups: () => [],
			setGroups: () => {},
			addTab: () => {
				throw Error("Unexpected tab restore")
			},
			snapshots: makeSnapshots(),
		})
		yield* persistence.register(owner)
		yield* persistence.register(other)
		expect(persistence.flushHistory(other)).toBe(false)
		expect(persistence.flushHistory(owner)).toBe(true)
		const previous = openSync(file, "r")
		try {
			persistence.historyChanged(owner)
			owner.history = []
			expect(persistence.flushHistory(owner)).toBe(true)
			expect(readFileSync(file, "utf8")).toBe("[]")
			// A reader holding the previous file still sees the entire pre-rename document.
			expect(savedHistory.read(readFileSync(previous, "utf8"))).toEqual([visit])
		} finally {
			closeSync(previous)
		}
		yield* TestClock.adjust(3000)
		profiles.shift()
		owner.history = [visit]
		expect(persistence.flushHistory(owner)).toBe(false)
		expect(readFileSync(file, "utf8")).toBe("[]")
		expect(readdirSync(dir)).toEqual([savedHistory.name])
	}).pipe(
		Effect.scoped,
		Effect.provide([Storage.layer, NodeServices.layer, TestClock.layer()]),
		Effect.runPromise,
	))

/** The history file's writer alone, for a profile in a fresh folder, on a clock the test moves. */
const historyWriter = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem
	const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bark-history-" })
	const visit = { url: "https://example.org/", title: "Test", favicon: null, lastVisit: 1 }
	const cache: Pick<Profile, "dir" | "private" | "history"> = { dir, private: false, history: [visit] }
	// SAFETY: registration and history writes only read the profile directory, privacy flag and history.
	const owner = cache as Profile
	const saves: Array<string> = []
	const disk = yield* Storage
	const persistence = yield* makeTabPersistence({
		profiles: [owner],
		tabs: new Map(),
		tearingDown: () => false,
		groupOf: () => undefined,
		groups: () => [],
		setGroups: () => {},
		addTab: () => {
			throw Error("Unexpected tab restore")
		},
		snapshots: makeSnapshots(),
	}).pipe(
		Effect.provideService(Storage, {
			...disk,
			save: (_file, text) => Effect.sync(() => saves.push(text) > 0),
		}),
	)
	yield* persistence.register(owner)
	return { owner, persistence, saves, visit, file: join(dir, savedHistory.name) }
})

it("writes visits the journal holds once for a long burst, and at once when Bark quits", () =>
	Effect.gen(function* () {
		const { owner, persistence, saves, visit, file } = yield* historyWriter
		// A page every ten seconds for 25 minutes: each used to write the whole file.
		for (let page = 0; page < 150; page++) {
			owner.history = [{ ...visit, url: `https://example.org/${page}` }]
			persistence.historyChanged(owner, true)
			yield* TestClock.adjust("10 seconds")
		}
		expect(saves).toEqual([])
		yield* TestClock.adjust("5 minutes")
		expect(saves).toEqual([savedHistory.write(owner.history)])

		owner.history = [{ ...visit, url: "https://last.example/" }]
		persistence.historyChanged(owner, true)
		expect(existsSync(file)).toBe(false)
		persistence.flush()
		expect(savedHistory.read(readFileSync(file, "utf8"))).toEqual(owner.history)
	}).pipe(
		Effect.scoped,
		Effect.provide([Storage.layer, NodeServices.layer, TestClock.layer()]),
		Effect.runPromise,
	))

it("writes a visit the journal could not take within two seconds, even while journaled ones wait", () =>
	Effect.gen(function* () {
		const { owner, persistence, saves } = yield* historyWriter
		persistence.historyChanged(owner, true)
		yield* TestClock.adjust("1 minute")
		expect(saves).toEqual([])
		persistence.historyChanged(owner)
		yield* TestClock.adjust("2 seconds")
		expect(saves).toHaveLength(1)
		// That write held the journaled visit too: nothing is left to write later.
		yield* TestClock.adjust("1 hour")
		expect(saves).toHaveLength(1)
	}).pipe(
		Effect.scoped,
		Effect.provide([Storage.layer, NodeServices.layer, TestClock.layer()]),
		Effect.runPromise,
	))
