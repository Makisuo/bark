import type { UpdateState } from "@bark/protocol"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
	compareVersions,
	DEFAULT_FEED_URL,
	designatedRequirementOf,
	feedUrlOf,
	installProblem,
	launchedAs,
	offeredUpdate,
	patchSources,
	releasesFeed,
	stepUpdate,
	type UpdateEvent,
	UpdateFeed,
	withPatches,
	worthPatching,
	updatedCardOf,
	updatedCardUrl,
	zipUrlOf,
} from "./updates.ts"

const idle: UpdateState = { version: "0.1.2", status: { _tag: "Idle" }, manual: false }

const run = (events: ReadonlyArray<UpdateEvent>, from: UpdateState = idle) => events.reduce(stepUpdate, from)

describe("stepUpdate", () => {
	it("finds, downloads and readies an update on a quiet check", () => {
		const state = run([
			{ _tag: "CheckStarted", manual: false },
			{ _tag: "Available" },
			{ _tag: "Downloaded", version: "0.1.3" },
		])
		expect(state).toEqual({ ...idle, status: { _tag: "Ready", version: "0.1.3" } })
	})

	it("goes quietly back to idle when a quiet check finds nothing or fails", () => {
		expect(run([{ _tag: "CheckStarted", manual: false }, { _tag: "NotAvailable" }])).toEqual(idle)
		expect(
			run([
				{ _tag: "CheckStarted", manual: false },
				{ _tag: "Failed", message: "offline" },
			]),
		).toEqual(idle)
	})

	it("says up to date or what failed when the user asked, until it is dismissed", () => {
		const upToDate = run([{ _tag: "CheckStarted", manual: true }, { _tag: "NotAvailable" }])
		expect(upToDate).toEqual({ ...idle, status: { _tag: "UpToDate" }, manual: true })
		expect(stepUpdate(upToDate, { _tag: "Dismissed" })).toEqual(idle)

		const failed = run([
			{ _tag: "CheckStarted", manual: true },
			{ _tag: "Failed", message: "offline" },
		])
		expect(failed.status).toEqual({ _tag: "Failed", message: "offline" })
	})

	it("makes a running quiet check the user's when they check during it", () => {
		const state = run([
			{ _tag: "CheckStarted", manual: false },
			{ _tag: "Available" },
			{ _tag: "CheckStarted", manual: true },
		])
		expect(state).toEqual({ ...idle, status: { _tag: "Downloading" }, manual: true })
		expect(stepUpdate(state, { _tag: "Failed", message: "disk full" }).status._tag).toBe("Failed")
	})

	it("keeps a downloaded update ready whatever comes after it", () => {
		const ready: UpdateState = { ...idle, status: { _tag: "Ready", version: "0.1.3" } }
		for (const event of [
			{ _tag: "CheckStarted", manual: true },
			{ _tag: "Failed", message: "offline" },
			{ _tag: "NotAvailable" },
			{ _tag: "Dismissed" },
		] satisfies ReadonlyArray<UpdateEvent>)
			expect(stepUpdate(ready, event)).toBe(ready)
	})

	it("does not dismiss a check that is still running", () => {
		const checking = run([{ _tag: "CheckStarted", manual: true }])
		expect(stepUpdate(checking, { _tag: "Dismissed" })).toBe(checking)
	})
})

describe("launchedAs", () => {
	it("announces a release newer than the one that last ran here, until it is dismissed", () => {
		const updated = launchedAs({ ranVersion: "0.2.0", updatedCard: null }, "0.2.1")
		expect(updated).toEqual({ ranVersion: "0.2.1", updatedCard: "0.2.1" })
		// The next launch of the same release keeps the card; once dismissed it does not come back.
		expect(launchedAs(updated, "0.2.1")).toEqual(updated)
		expect(launchedAs({ ...updated, updatedCard: null }, "0.2.1").updatedCard).toBeNull()
	})

	it("replaces a card not yet dismissed with the next update's", () => {
		expect(launchedAs({ ranVersion: "0.2.1", updatedCard: "0.2.1" }, "0.3.0").updatedCard).toBe("0.3.0")
	})

	it("says nothing on a new install, an older release or a development build", () => {
		expect(launchedAs({ ranVersion: null, updatedCard: null }, "0.2.1")).toEqual({
			ranVersion: "0.2.1",
			updatedCard: null,
		})
		expect(launchedAs({ ranVersion: "0.3.0", updatedCard: "0.3.0" }, "0.2.1").updatedCard).toBeNull()
		const kept = { ranVersion: "0.2.1", updatedCard: "0.2.1" }
		expect(launchedAs(kept, "dev")).toBe(kept)
	})

	it("announces the first release that keeps a version to a layout from before", () => {
		expect(launchedAs({ ranVersion: "0.0.0", updatedCard: null }, "0.2.1").updatedCard).toBe("0.2.1")
	})
})

describe("updatedCardOf", () => {
	it("asks for a star until the row was pressed", () => {
		const prefs = { ranVersion: "0.2.1", updatedCard: "0.2.1", starAsked: false }
		expect(updatedCardOf(prefs)).toEqual({ version: "0.2.1", rows: ["WhatsNew", "Star"] })
		expect(updatedCardOf({ ...prefs, starAsked: true })?.rows).toEqual(["WhatsNew"])
		expect(updatedCardOf({ ...prefs, updatedCard: null })).toBeNull()
	})

	it("opens the release's notes and Bark's repository", () => {
		expect(updatedCardUrl("WhatsNew", "0.2.1")).toBe("https://barkbrowser.com/releases/0.2.1")
		expect(updatedCardUrl("Star", "0.2.1")).toBe("https://github.com/Makisuo/bark")
	})
})

describe("compareVersions", () => {
	it("compares each part as a number", () => {
		expect(compareVersions("0.1.10", "0.1.9")).toBeGreaterThan(0)
		expect(compareVersions("0.9.0", "0.10.0")).toBeLessThan(0)
		expect(compareVersions("1.0.0", "0.99.99")).toBeGreaterThan(0)
		expect(compareVersions("v1.2.3", "1.2.3")).toBe(0)
	})

	it("counts a version that is not x.y.z as older than any that is", () => {
		expect(compareVersions("1.2", "0.0.1")).toBeLessThan(0)
		expect(compareVersions("0.0.1", "nightly")).toBeGreaterThan(0)
		expect(compareVersions("nightly", "beta")).toBe(0)
	})
})

describe("installProblem", () => {
	it("refuses a Bark run from its disk image or from App Translocation", () => {
		expect(installProblem("/Volumes/Bark/Bark.app/Contents/Resources/app")).toMatch(/Applications/)
		expect(
			installProblem("/private/var/folders/x/AppTranslocation/ABC/d/Bark.app/Contents/Resources/app"),
		).toMatch(/Applications/)
		expect(installProblem("/Applications/Bark.app/Contents/Resources/app")).toBeUndefined()
		expect(installProblem("/Users/ada/Applications/Bark.app/Contents/Resources/app")).toBeUndefined()
	})
})

describe("feedUrlOf", () => {
	it("reads the latest release's feed unless told otherwise", () => {
		expect(feedUrlOf({})).toBe(DEFAULT_FEED_URL)
		expect(feedUrlOf({ BARK_UPDATE_URL: " " })).toBe(DEFAULT_FEED_URL)
		expect(feedUrlOf({ BARK_UPDATE_URL: "http://localhost:8000/RELEASES.json" })).toBe(
			"http://localhost:8000/RELEASES.json",
		)
		expect(feedUrlOf({ BARK_UPDATES: "0", BARK_UPDATE_URL: "http://localhost:8000/x" })).toBeUndefined()
	})

	it("reads the feed under the name it always had", () => {
		// The Barks already installed read this one.
		expect(feedUrlOf({})).toBe(
			"https://github.com/Makisuo/bark-releases/releases/latest/download/RELEASES.json",
		)
	})

	it("takes a feed from the environment only when it is on this machine", () => {
		expect(feedUrlOf({ BARK_UPDATE_URL: "http://127.0.0.1:8000/RELEASES.json" })).toBe(
			"http://127.0.0.1:8000/RELEASES.json",
		)
		expect(feedUrlOf({ BARK_UPDATE_URL: "https://updates.example/RELEASES.json" })).toBe(DEFAULT_FEED_URL)
		expect(feedUrlOf({ BARK_UPDATE_URL: "http://localhost.example/RELEASES.json" })).toBe(
			DEFAULT_FEED_URL,
		)
		expect(feedUrlOf({ BARK_UPDATE_URL: "file:///tmp/RELEASES.json" })).toBe(DEFAULT_FEED_URL)
	})
})

describe("releasesFeed", () => {
	it("names the release to update to, with its zip, as Squirrel.Mac reads it", () => {
		const url = zipUrlOf("Makisuo/bark-releases", "0.1.3")
		const feed = releasesFeed("0.1.3", url, new Date("2026-12-03T10:00:00Z"), "Faster tabs")
		expect(url).toBe(
			"https://github.com/Makisuo/bark-releases/releases/download/v0.1.3/Bark-0.1.3-arm64.zip",
		)
		// Squirrel finds the entry whose version is `currentRelease` and reads `updateTo` from it.
		const current = feed.releases.find((release) => release.version === feed.currentRelease)
		expect(current?.updateTo).toEqual({
			version: "0.1.3",
			pub_date: "2026-12-03T10:00:00Z",
			notes: "Faster tabs",
			name: "0.1.3",
			url,
		})
	})

	it("refuses a version Squirrel could not compare", () => {
		expect(() => releasesFeed("0.1", "https://example.com/a.zip", new Date(0), "")).toThrow(/0\.1/)
	})
})

describe("offeredUpdate", () => {
	const url = zipUrlOf("Makisuo/bark-releases", "0.1.3")
	const feed = releasesFeed("0.1.3", url, new Date("2026-12-03T10:00:00Z"), "")

	it("offers the feed's release when it is newer than the running Bark", () => {
		expect(offeredUpdate(feed, "0.1.2", DEFAULT_FEED_URL)).toEqual({ version: "0.1.3", url })
		expect(offeredUpdate(feed, "0.1.3", DEFAULT_FEED_URL)).toBeUndefined()
		expect(offeredUpdate(feed, "0.2.0", DEFAULT_FEED_URL)).toBeUndefined()
	})

	it("offers nothing when the feed names no release of its own version", () => {
		expect(offeredUpdate({ ...feed, currentRelease: "0.1.4" }, "0.1.2", DEFAULT_FEED_URL)).toBeUndefined()
	})

	it("downloads over HTTPS, or from this machine only with a feed on it", () => {
		const local = releasesFeed("0.1.3", "http://127.0.0.1:8000/Bark-0.1.3-arm64.zip", new Date(0), "")
		const plain = releasesFeed("0.1.3", "http://example.com/Bark.zip", new Date(0), "")
		expect(offeredUpdate(local, "0.1.2", "http://127.0.0.1:8000/RELEASES.json")?.url).toBe(
			"http://127.0.0.1:8000/Bark-0.1.3-arm64.zip",
		)
		expect(offeredUpdate(local, "0.1.2", DEFAULT_FEED_URL)).toBeUndefined()
		expect(offeredUpdate(plain, "0.1.2", "http://127.0.0.1:8000/RELEASES.json")).toBeUndefined()
	})
})

describe("offeredUpdate's patch", () => {
	const url = zipUrlOf("Makisuo/bark-releases", "0.1.3")
	const plain = releasesFeed("0.1.3", url, new Date("2026-12-03T10:00:00Z"), "")
	const patch = { from: "0.1.2", url: "https://example.com/a.patch", size: 12, sha256: "a".repeat(64) }
	/** The patch offered to a Bark at 0.1.2, from the feed as it is read. */
	const offered = (patches: unknown, feedUrl = DEFAULT_FEED_URL) =>
		offeredUpdate(
			Schema.decodeSync(UpdateFeed)({
				...plain,
				releases: plain.releases.map((release) => ({ ...release, patches })),
			}),
			"0.1.2",
			feedUrl,
		)

	it("is the one from the running version", () => {
		expect(offered([{ ...patch, from: "0.1.1" }, patch])).toEqual({ version: "0.1.3", url, patch })
		expect(offered([{ ...patch, from: "0.1.1" }])).toEqual({ version: "0.1.3", url })
	})

	it("never costs the update when it makes no sense", () => {
		for (const patches of [
			null,
			"patches",
			[{ from: "0.1.2" }],
			[{ ...patch, size: 0 }],
			[{ ...patch, size: 1e12 }],
			[{ ...patch, sha256: "../../x" }],
			[{ ...patch, url: "http://example.com/a.patch" }],
			[{ ...patch, url: "file:///tmp/a.patch" }],
			[{ ...patch, url: "http://127.0.0.1:8000/a.patch" }],
		])
			expect(offered(patches)).toEqual({ version: "0.1.3", url })
	})
})

describe("a release's patches", () => {
	const release = (tag_name: string, prerelease: boolean, draft = false) => ({
		tag_name,
		prerelease,
		draft,
	})

	it("are from the last few releases, and the last stable one", () => {
		const releases = [
			release("v0.3.5", true),
			release("v0.3.10", true),
			release("v0.3.9", true, true),
			release("v0.3.8", true),
			release("v0.3.2", false),
			release("v0.3.1", false),
			release("nightly", false),
			release("v0.3.11", false),
		]
		expect(patchSources(releases, "0.3.11")).toEqual(["0.3.10", "0.3.8", "0.3.5", "0.3.2"])
		expect(patchSources(releases.slice(4), "0.3.11")).toEqual(["0.3.2", "0.3.1"])
		expect(patchSources([], "0.3.11")).toEqual([])
	})

	it("are left out when they save too little", () => {
		expect(worthPatching(12_000_000, 287_000_000)).toBe(true)
		expect(worthPatching(150_000_000, 287_000_000)).toBe(false)
		expect(worthPatching(300_000_000, 900_000_000)).toBe(false)
	})

	it("go beside what Squirrel and older Barks read, which stays as it was", () => {
		const url = zipUrlOf("Makisuo/bark-releases", "0.1.3")
		const feed = releasesFeed("0.1.3", url, new Date("2026-12-03T10:00:00Z"), "Faster tabs")
		const patch = { from: "0.1.2", url: "https://example.com/a.patch", size: 12, sha256: "a".repeat(64) }
		const written = JSON.parse(withPatches(JSON.stringify(feed), [patch]))
		expect(written).toEqual({
			...feed,
			releases: feed.releases.map((each) => ({ ...each, patches: [patch] })),
		})
		expect(
			offeredUpdate(Schema.decodeUnknownSync(UpdateFeed)(written), "0.1.2", DEFAULT_FEED_URL),
		).toEqual({
			version: "0.1.3",
			url,
			patch,
		})
	})
})

describe("designatedRequirementOf", () => {
	it("reads the requirement codesign prints for a Developer ID app", () => {
		const printed =
			'designated => identifier "dev.bark.browser" and anchor apple generic and certificate leaf[subject.OU] = S6GNBR7Z39\n'
		expect(designatedRequirementOf(printed)).toBe(
			'identifier "dev.bark.browser" and anchor apple generic and certificate leaf[subject.OU] = S6GNBR7Z39',
		)
	})

	it("has none for an app signed ad hoc, or not at all", () => {
		expect(designatedRequirementOf('designated => cdhash H"0123abcd"\n')).toBeUndefined()
		expect(designatedRequirementOf("")).toBeUndefined()
	})
})
