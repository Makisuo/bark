import { ArchivedTabId, type ArchivedTab, archiveAfterMs, ProfileId } from "@bark/protocol"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, FileSystem, Layer, Option } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import {
	ARCHIVE_LIMIT,
	archivable,
	iconWorthKeeping,
	ArchiveStore,
	savedArchive,
	withArchived,
	withImported,
	worthKeeping,
} from "./archive.ts"
import { Storage } from "./storage.ts"

const HOUR = 60 * 60 * 1000

const entry = (id: string, url: string): ArchivedTab => ({
	id: ArchivedTabId.make(id),
	url,
	title: id,
	favicon: null,
	archivedAt: 0,
	reason: "Archived",
})

describe("archivable", () => {
	const idle = { zone: "Today", current: false, busy: false, lastShown: 0 } as const

	it("archives a Today tab once it has gone unseen for as long as the profile keeps them", () => {
		expect(archivable(idle, "12Hours", 12 * HOUR - 1)).toBe(false)
		expect(archivable(idle, "12Hours", 12 * HOUR)).toBe(true)
		expect(archivable(idle, "7Days", 12 * HOUR)).toBe(false)
		expect(archivable(idle, "30Days", archiveAfterMs("30Days"))).toBe(true)
	})

	it("spares what the sleep timer spares, and Favorites and Pinned tabs", () => {
		const late = 31 * 24 * HOUR
		expect(archivable({ ...idle, current: true }, "12Hours", late)).toBe(false)
		expect(archivable({ ...idle, busy: true }, "12Hours", late)).toBe(false)
		expect(archivable({ ...idle, zone: "Pinned" }, "12Hours", late)).toBe(false)
		expect(archivable({ ...idle, zone: "Favorite" }, "12Hours", late)).toBe(false)
	})
})

describe("withArchived", () => {
	it("puts the new tabs first and moves an address already there up rather than keeping it twice", () => {
		const before = [entry("old-a", "https://a.example"), entry("old-b", "https://b.example")]
		const after = withArchived(before, [
			entry("new-b", "https://b.example"),
			entry("new-b2", "https://b.example"),
		])
		expect(after.map((tab) => tab.id)).toEqual(["new-b", "old-a"])
	})

	it("keeps the newest when it is full", () => {
		const full = Array.from({ length: ARCHIVE_LIMIT }, (_, at) =>
			entry(`e${at}`, `https://${at}.example`),
		)
		const after = withArchived(full, [entry("fresh", "https://fresh.example")])
		expect(after).toHaveLength(ARCHIVE_LIMIT)
		expect(after[0]?.id).toBe("fresh")
		expect(after.at(-1)?.id).toBe(`e${ARCHIVE_LIMIT - 2}`)
	})
})

describe("withImported", () => {
	const at = (id: string, url: string, archivedAt: number) => ({ ...entry(id, url), archivedAt })

	it("files another browser's tabs among the profile's by when each was archived", () => {
		const own = [at("own-new", "https://new.example", 30), at("own-old", "https://old.example", 10)]
		const after = withImported(own, [
			at("arc-mid", "https://mid.example", 20),
			at("arc-oldest", "https://x.example", 5),
		])
		expect(after.map(({ id }) => id)).toEqual(["own-new", "arc-mid", "own-old", "arc-oldest"])
	})

	it("keeps the profile's own for an address in both", () => {
		const own = [at("own", "https://a.example", 10)]
		expect(withImported(own, [at("arc", "https://a.example", 20)]).map(({ id }) => id)).toEqual(["own"])
		expect(withImported(own, [at("arc", "https://a.example", 5)]).map(({ id }) => id)).toEqual(["own"])
	})

	it("lets none of a full Archive's own go for newer imported tabs", () => {
		const own = Array.from({ length: ARCHIVE_LIMIT }, (_, n) =>
			at(`own${n}`, `https://own${n}.example`, n),
		)
		const newer = Array.from({ length: ARCHIVE_LIMIT }, (_, n) =>
			at(`arc${n}`, `https://arc${n}.example`, 10_000 + n),
		)
		expect(withImported(own, newer).map(({ id }) => id)).toEqual(own.map(({ id }) => id).toReversed())
	})

	it("fills only the room an Archive has left, with the newest imported tabs", () => {
		const own = Array.from({ length: ARCHIVE_LIMIT - 2 }, (_, n) =>
			at(`own${n}`, `https://own${n}.example`, 100 + n),
		)
		const after = withImported(own, [
			at("arc-old", "https://old.example", 1),
			at("arc-new", "https://new.example", 3),
			at("arc-mid", "https://mid.example", 2),
		])
		expect(after).toHaveLength(ARCHIVE_LIMIT)
		expect(after.slice(-2).map(({ id }) => id)).toEqual(["arc-new", "arc-mid"])
	})

	it("keeps the newest when there are more than the Archive holds", () => {
		const imported = Array.from({ length: ARCHIVE_LIMIT + 20 }, (_, n) =>
			at(`i${n}`, `https://${n}.example`, n),
		)
		const after = withImported([], imported)
		expect(after).toHaveLength(ARCHIVE_LIMIT)
		expect(after[0]?.id).toBe(`i${ARCHIVE_LIMIT + 19}`)
		expect(after.at(-1)?.id).toBe("i20")
	})
})

describe("savedArchive", () => {
	it("reads a missing or foreign file as an empty Archive that archives after 12 hours", () => {
		expect(savedArchive.read(undefined)).toEqual({ after: "12Hours", littleAfter: "6Hours", tabs: [] })
		expect(savedArchive.read('{"tabs":"nope"}')).toEqual({
			after: "12Hours",
			littleAfter: "6Hours",
			tabs: [],
		})
	})

	it("reads a file from before Little Arcs were archived as archiving them after 6 hours", () => {
		const text = JSON.stringify({ after: "7Days", tabs: [] })
		expect(savedArchive.read(text)).toEqual({ after: "7Days", littleAfter: "6Hours", tabs: [] })
		expect(savedArchive.readable(text)).toBe("Whole")
		expect(savedArchive.read(JSON.stringify({ littleAfter: "Never", tabs: [] })).littleAfter).toBe(
			"6Hours",
		)
	})

	it("drops an entry it cannot read and keeps the rest", () => {
		const good = entry("a", "https://a.example")
		const text = JSON.stringify({ after: "Forever", tabs: [{ ...good, reason: "Later" }, good] })
		expect(savedArchive.read(text)).toEqual({ after: "12Hours", littleAfter: "6Hours", tabs: [good] })
		expect(savedArchive.readable(text)).toBe("Partial")
	})

	it("tells a file read whole from one that cannot be read at all", () => {
		const whole = savedArchive.write({
			after: "7Days",
			littleAfter: "1Hour",
			tabs: [entry("a", "https://a.example")],
		})
		expect(savedArchive.readable(whole)).toBe("Whole")
		expect(savedArchive.readable('{"tabs":"nope"}')).toBe("Unreadable")
	})

	it("reads back what it wrote", () => {
		const archive = {
			after: "7Days",
			littleAfter: "12Hours",
			tabs: [entry("a", "https://a.example")],
		} as const
		expect(savedArchive.read(savedArchive.write(archive))).toEqual(archive)
	})
})

describe("worthKeeping", () => {
	it("lets blank pages go", () => {
		expect(worthKeeping({ url: "about:blank", title: "", favicon: null })).toBe(false)
		expect(worthKeeping({ url: "", title: "", favicon: null })).toBe(false)
		expect(worthKeeping({ url: "https://a.example", title: "", favicon: null })).toBe(true)
	})
})

describe("iconWorthKeeping", () => {
	it("drops the empty icon a page without one reports, and keeps a real one", () => {
		expect(iconWorthKeeping("data:,")).toBeNull()
		expect(iconWorthKeeping("https://a.example/favicon.ico")).toBe("https://a.example/favicon.ico")
	})
})

describe("ArchiveStore", () => {
	const profile = ProfileId.make("default")

	/** Runs `test` with a store over a directory of its own, and the clock at `now`. */
	const withStore = <A>(
		test: (
			store: ArchiveStore["Service"],
			storage: Storage["Service"],
			directory: string,
		) => Effect.Effect<A>,
	) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const directory = yield* fs.makeTempDirectoryScoped({ prefix: "bark-archive-" })
			yield* TestClock.setTime(1_000_000)
			return yield* test(yield* ArchiveStore, yield* Storage, directory)
		}).pipe(
			Effect.scoped,
			Effect.provide(
				ArchiveStore.layer.pipe(
					Layer.provideMerge(Storage.layer),
					Layer.provideMerge(NodeServices.layer),
					Layer.provideMerge(TestClock.layer()),
				),
			),
			Effect.runPromise,
		)

	it("keeps archived tabs in the profile's file, and gives one back once to restore it", async () => {
		const [shown, reread, taken, again, left] = await withStore((store, storage, directory) =>
			Effect.gen(function* () {
				yield* store.open(profile, directory)
				yield* store.add(
					profile,
					[
						{ url: "https://a.example", title: "A", favicon: null },
						{ url: "about:blank", title: "", favicon: null },
					],
					"Cleared",
				)
				yield* store.setAfter(profile, "24Hours")
				const shown = store.of(profile)
				const reread = savedArchive.read(yield* storage.read(`${directory}/${savedArchive.name}`))
				const id = shown.tabs[0]?.id ?? ArchivedTabId.make("missing")
				const taken = yield* store.take(profile, id)
				const again = yield* store.take(profile, id)
				return [shown, reread, taken, again, store.of(profile)] as const
			}),
		)
		expect(shown.after).toBe("24Hours")
		expect(shown.tabs).toMatchObject([
			{ url: "https://a.example", archivedAt: 1_000_000, reason: "Cleared" },
		])
		expect(reread).toEqual(shown)
		expect(Option.getOrUndefined(taken)?.url).toBe("https://a.example")
		expect(Option.isNone(again)).toBe(true)
		expect(left.tabs).toEqual([])
	})

	it("brings another browser's archived tabs in by their own times, and says how many it kept", async () => {
		const [kept, tabs] = await withStore((store, _storage, directory) =>
			Effect.gen(function* () {
				yield* store.open(profile, directory)
				yield* store.add(
					profile,
					[{ url: "https://own.example", title: "Own", favicon: null }],
					"Archived",
				)
				const kept = yield* store.bring(profile, [
					{
						url: "https://arc.example",
						title: "Arc",
						favicon: "data:,",
						archivedAt: 500,
						reason: "Cleared",
					},
					{
						url: "https://own.example",
						title: "Older",
						favicon: null,
						archivedAt: 1,
						reason: "Archived",
					},
					{ url: "about:blank", title: "", favicon: null, archivedAt: 600, reason: "Archived" },
				])
				return [kept, store.of(profile).tabs] as const
			}),
		)
		expect(kept).toBe(1)
		expect(tabs).toMatchObject([
			{ url: "https://own.example", title: "Own", archivedAt: 1_000_000 },
			{ url: "https://arc.example", title: "Arc", favicon: null, archivedAt: 500, reason: "Cleared" },
		])
	})

	it("brings none into a full Archive, keeping all of the profile's own", async () => {
		const [kept, before, after] = await withStore((store, _storage, directory) =>
			Effect.gen(function* () {
				yield* store.open(profile, directory)
				yield* store.add(
					profile,
					Array.from({ length: ARCHIVE_LIMIT }, (_, n) => ({
						url: `https://own${n}.example`,
						title: `Own ${n}`,
						favicon: null,
					})),
					"Archived",
				)
				const before = store.of(profile).tabs
				const kept = yield* store.bring(profile, [
					{
						url: "https://arc.example",
						title: "Arc",
						favicon: null,
						archivedAt: 2_000_000,
						reason: "Archived",
					},
				])
				return [kept, before, store.of(profile).tabs] as const
			}),
		)
		expect(before).toHaveLength(ARCHIVE_LIMIT)
		expect(kept).toBe(0)
		expect(after).toEqual(before)
	})
})
