import { TabId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { type RecentEntry, recentTabs, stepCard } from "./recent-tabs.ts"

const since = 1_000
const entry = (id: string, lastShown: number | undefined, split?: string): RecentEntry =>
	split === undefined ? { id: TabId.make(id), lastShown } : { id: TabId.make(id), lastShown, split }
const ids = (...names: ReadonlyArray<string>) => names.map((name) => TabId.make(name))

describe("recent tabs", () => {
	it("lists the tab on screen first, then the rest newest first", () => {
		const entries = [entry("a", 1_100), entry("b", 1_300), entry("c", 1_200)]
		expect(recentTabs(entries, TabId.make("a"), since)).toEqual(ids("a", "b", "c"))
	})

	it("leaves out tabs last shown before this session, but never the tab on screen", () => {
		const entries = [
			entry("old", 500),
			entry("never", undefined),
			entry("new", 1_500),
			entry("here", 100),
		]
		expect(recentTabs(entries, TabId.make("here"), since)).toEqual(ids("here", "new"))
	})

	it("shows a split as one card that goes to its newest pane", () => {
		const entries = [entry("left", 1_400, "s"), entry("right", 1_600, "s"), entry("solo", 1_500)]
		expect(recentTabs(entries, TabId.make("solo"), since)).toEqual(ids("solo", "right"))
		expect(recentTabs(entries, TabId.make("left"), since)).toEqual(ids("left", "solo"))
	})

	it("breaks ties by sidebar order and stops at the limit", () => {
		const entries = ["a", "b", "c", "d", "e", "f"].map((name) => entry(name, 2_000))
		expect(recentTabs(entries, null, since)).toEqual(ids("a", "b", "c", "d", "e"))
		expect(recentTabs(entries, null, since, 2)).toEqual(ids("a", "b"))
	})

	it("wraps at both ends", () => {
		expect(stepCard(4, 1, 5)).toBe(0)
		expect(stepCard(0, -1, 5)).toBe(4)
		expect(stepCard(1, 1, 5)).toBe(2)
		expect(stepCard(0, 1, 0)).toBe(0)
	})
})
