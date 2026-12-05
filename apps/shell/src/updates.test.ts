import type { UpdateState } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import {
	compareVersions,
	DEFAULT_FEED_URL,
	feedFolderOf,
	feedUrlOf,
	type Installation,
	installProblem,
	isReadOnlyError,
	releasesFeed,
	routeOf,
	stepUpdate,
	type UpdateEvent,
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

	it("recognizes Squirrel's read-only volume error", () => {
		expect(isReadOnlyError("Cannot update while running on a read-only volume")).toBe(true)
		expect(isReadOnlyError("The network connection was lost.")).toBe(false)
	})
})

describe("feedUrlOf", () => {
	it("reads the latest release's feed unless told otherwise", () => {
		expect(feedUrlOf({}, "arm64")).toBe(DEFAULT_FEED_URL)
		expect(feedUrlOf({ BARK_UPDATE_URL: " " }, "arm64")).toBe(DEFAULT_FEED_URL)
		expect(feedUrlOf({ BARK_UPDATE_URL: "http://localhost:8000/RELEASES.json" }, "x64")).toBe(
			"http://localhost:8000/RELEASES.json",
		)
		expect(
			feedUrlOf({ BARK_UPDATES: "0", BARK_UPDATE_URL: "http://localhost:8000/x" }, "arm64"),
		).toBeUndefined()
	})

	it("reads an Intel Mac's own feed, and Apple Silicon's under the name it always had", () => {
		// The Apple Silicon Barks already installed read this one.
		expect(feedUrlOf({}, "arm64")).toBe(
			"https://github.com/Makisuo/bark-releases/releases/latest/download/RELEASES.json",
		)
		expect(feedUrlOf({}, "x64")).toBe(
			"https://github.com/Makisuo/bark-releases/releases/latest/download/RELEASES-x64.json",
		)
	})

	it("takes a feed from the environment only when it is on this machine", () => {
		expect(feedUrlOf({ BARK_UPDATE_URL: "http://127.0.0.1:8000/RELEASES.json" }, "arm64")).toBe(
			"http://127.0.0.1:8000/RELEASES.json",
		)
		expect(feedUrlOf({ BARK_UPDATE_URL: "https://updates.example/RELEASES.json" }, "arm64")).toBe(
			DEFAULT_FEED_URL,
		)
		expect(feedUrlOf({ BARK_UPDATE_URL: "http://localhost.example/RELEASES.json" }, "arm64")).toBe(
			DEFAULT_FEED_URL,
		)
		expect(feedUrlOf({ BARK_UPDATE_URL: "file:///tmp/RELEASES.json" }, "arm64")).toBe(DEFAULT_FEED_URL)
	})
})

describe("feedFolderOf", () => {
	it("reads electron-updater's feeds from the folder the Mac's is in", () => {
		expect(feedFolderOf(DEFAULT_FEED_URL)).toBe(
			"https://github.com/Makisuo/bark-releases/releases/latest/download/",
		)
		expect(feedFolderOf("http://localhost:8000/RELEASES.json")).toBe("http://localhost:8000/")
	})
})

describe("routeOf", () => {
	const at = (where: Partial<Installation>): Installation => ({
		platform: "linux",
		appImage: undefined,
		packageType: undefined,
		installed: false,
		...where,
	})

	it("updates the Mac app with Squirrel", () => {
		expect(routeOf(at({ platform: "darwin" }))._tag).toBe("Squirrel")
	})

	it("updates Windows only where the installer put Bark", () => {
		expect(routeOf(at({ platform: "win32", installed: true }))._tag).toBe("Nsis")
		expect(routeOf(at({ platform: "win32" }))).toEqual({
			_tag: "Cannot",
			message: expect.stringMatching(/portable/),
		})
	})

	it("updates an AppImage, or Bark installed from the .deb, but not the tarball", () => {
		expect(routeOf(at({ appImage: "/home/ada/Bark.AppImage" }))._tag).toBe("AppImage")
		// An AppImage's Bark is updated as one, whatever else it says.
		expect(routeOf(at({ appImage: "/home/ada/Bark.AppImage", packageType: "deb" }))._tag).toBe("AppImage")
		expect(routeOf(at({ packageType: "deb" }))._tag).toBe("Deb")
		expect(routeOf(at({ appImage: "" }))).toEqual({
			_tag: "Cannot",
			message: expect.stringMatching(/tarball/),
		})
	})
})

describe("releasesFeed", () => {
	it("names the release Squirrel.Mac should update to, with its zip", () => {
		const url = zipUrlOf("Makisuo/bark-releases", "0.1.3", "arm64")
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

	it("names the Intel zip in the Intel feed", () => {
		expect(zipUrlOf("Makisuo/bark-releases", "0.1.3", "x64")).toBe(
			"https://github.com/Makisuo/bark-releases/releases/download/v0.1.3/Bark-0.1.3-x64.zip",
		)
	})

	it("refuses a version Squirrel could not compare", () => {
		expect(() => releasesFeed("0.1", "https://example.com/a.zip", new Date(0), "")).toThrow(/0\.1/)
	})
})
