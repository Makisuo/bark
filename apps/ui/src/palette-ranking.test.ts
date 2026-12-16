import { describe, expect, it } from "vitest"
import {
	type ActionCandidate,
	rankActionScope,
	rankTabScope,
	recencyBoost,
	type TabCandidate,
} from "./palette-ranking.ts"

const SECOND = 1000
const HOUR = 3600 * SECOND
const DAY = 24 * HOUR
const now = 800_000_000_000

describe("recencyBoost", () => {
	it.each([
		[null, 0],
		[60 * SECOND, 30],
		[1800 * SECOND, 22],
		[2 * HOUR, 14],
		[3 * DAY, 7],
		[8 * DAY, 0],
	])("a visit %s ms ago adds %s", (age, boost) => {
		expect(recencyBoost(age)).toBe(boost)
	})
})

const tab = (item: string, score: number | null, lastShown: number | null): TabCandidate<string> => ({
	item,
	score,
	lastShown,
})

describe("rankTabScope", () => {
	it("lists every tab with nothing typed, the one seen last first and unseen ones after, in order", () => {
		const tabs = [
			tab("unopened-a", 0, null),
			tab("old", 0, now - HOUR),
			tab("unopened-b", 0, null),
			tab("new", 0, now),
		]
		expect(rankTabScope(tabs, false)).toEqual(["new", "old", "unopened-a", "unopened-b"])
	})

	// Bark's matcher already turns scattered letters away (`null`).
	it("ranks by match, then by recency, once typed", () => {
		const tabs = [
			tab("scattered", null, now),
			tab("word", 85, now - 60 * SECOND),
			tab("prefix-old", 100, now - 600 * SECOND),
			tab("prefix-new", 100, now),
			tab("url", 55, null),
		]
		expect(rankTabScope(tabs, true)).toEqual(["prefix-new", "prefix-old", "word", "url"])
	})

	it("has no rows without tabs or matches", () => {
		expect(rankTabScope([], false)).toEqual([])
		expect(rankTabScope([tab("a", null, now)], true)).toEqual([])
	})
})

const action = (item: string, score: number | null, uses: number): ActionCandidate<string> => ({
	item,
	score,
	uses,
})

describe("rankActionScope", () => {
	it("lists every action with nothing typed, the most used first, then in menu order", () => {
		const actions = [
			action("new-tab", 0, 0),
			action("archive", 0, 4),
			action("reload", 0, 0),
			action("sidebar", 9, 1),
		]
		expect(rankActionScope(actions, false)).toEqual(["archive", "sidebar", "new-tab", "reload"])
	})

	it("ranks the actions the text names by match, use breaking ties", () => {
		const actions = [
			action("unrelated", null, 10),
			action("add-top-split", 68, 0),
			action("add-split-view", 68, 2),
			action("split-prefix", 80, 0),
		]
		expect(rankActionScope(actions, true)).toEqual(["split-prefix", "add-split-view", "add-top-split"])
	})

	it("caps use, so a habit cannot bury a better name", () => {
		expect(rankActionScope([action("habit", 50, 500), action("named", 80, 0)], true)).toEqual([
			"named",
			"habit",
		])
	})
})
