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

describe("savedArchive", () => {
	it("reads a missing or foreign file as an empty Archive that archives after 12 hours", () => {
		expect(savedArchive.read(undefined)).toEqual({ after: "12Hours", tabs: [] })
		expect(savedArchive.read('{"tabs":"nope"}')).toEqual({ after: "12Hours", tabs: [] })
	})

	it("drops an entry it cannot read and keeps the rest", () => {
		const good = entry("a", "https://a.example")
		const text = JSON.stringify({ after: "Forever", tabs: [{ ...good, reason: "Later" }, good] })
		expect(savedArchive.read(text)).toEqual({ after: "12Hours", tabs: [good] })
		expect(savedArchive.readable(text)).toBe("Partial")
	})

	it("tells a file read whole from one that cannot be read at all", () => {
		const whole = savedArchive.write({ after: "7Days", tabs: [entry("a", "https://a.example")] })
		expect(savedArchive.readable(whole)).toBe("Whole")
		expect(savedArchive.readable('{"tabs":"nope"}')).toBe("Unreadable")
	})

	it("reads back what it wrote", () => {
		const archive = { after: "7Days", tabs: [entry("a", "https://a.example")] } as const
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
})
