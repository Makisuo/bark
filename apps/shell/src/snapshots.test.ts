import { describe, expect, it } from "vitest"
import { keepsSnapshot, makeSnapshots, SNAPSHOT_SCHEME, snapshotName, unusedSnapshots } from "./snapshots.ts"

describe("snapshots", () => {
	it("has no URL for an address it has no snapshot of", () => {
		expect(makeSnapshots().url("/profile", "https://example.com/")).toBeNull()
	})

	it("serves a snapshot taken at a URL that names its file, and a new one at a new URL", () => {
		const snapshots = makeSnapshots()
		snapshots.taken("/profile", "https://example.com/")
		const first = snapshots.url("/profile", "https://example.com/")
		expect(first?.startsWith(`${SNAPSHOT_SCHEME}://`)).toBe(true)
		expect(snapshots.file(first ?? "")).toEqual({
			dir: "/profile",
			name: snapshotName("https://example.com/"),
		})
		snapshots.taken("/profile", "https://example.com/")
		const second = snapshots.url("/profile", "https://example.com/")
		expect(second).not.toBe(first)
		expect(snapshots.file(second ?? "")).toEqual(snapshots.file(first ?? ""))
	})

	it("keeps each profile's snapshots apart", () => {
		const snapshots = makeSnapshots()
		snapshots.taken("/one", "https://example.com/")
		expect(snapshots.url("/two", "https://example.com/")).toBeNull()
	})

	it("knows the snapshots an earlier launch left", () => {
		const snapshots = makeSnapshots()
		snapshots.found("/profile", [snapshotName("https://example.com/"), "stray.txt"])
		const url = snapshots.url("/profile", "https://example.com/")
		expect(snapshots.file(url ?? "")?.name).toBe(snapshotName("https://example.com/"))
	})

	it("keeps none of a blank page or Bark's own", () => {
		expect(keepsSnapshot("about:blank")).toBe(false)
		expect(keepsSnapshot("bark://settings")).toBe(false)
		const snapshots = makeSnapshots()
		snapshots.taken("/profile", "about:blank")
		expect(snapshots.url("/profile", "about:blank")).toBeNull()
	})

	it("lets go of the snapshots no tab needs", () => {
		const kept = snapshotName("https://kept.example/")
		const gone = snapshotName("https://gone.example/")
		expect(unusedSnapshots([kept, gone], ["https://kept.example/", "about:blank"])).toEqual([gone])
	})
})
