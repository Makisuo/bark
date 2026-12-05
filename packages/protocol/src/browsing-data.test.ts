import { describe, expect, it } from "vitest"
import { CLEAR_RANGES, clearedSince, clearRangeLabel, forgetHistorySince } from "./browsing-data.ts"
import type { HistoryEntry } from "./history.ts"

const NOW = new Date(2026, 11, 5, 15, 30).getTime()
const HOUR = 60 * 60 * 1000

const visit = (url: string, lastVisit: number): HistoryEntry => ({
	url,
	title: url,
	favicon: null,
	lastVisit,
})

describe("clearedSince", () => {
	it("reaches back an hour, to local midnight, a week, or to the beginning", () => {
		expect(clearedSince("LastHour", NOW)).toBe(NOW - HOUR)
		expect(clearedSince("Today", NOW)).toBe(new Date(2026, 11, 5).getTime())
		expect(clearedSince("LastWeek", NOW)).toBe(NOW - 7 * 24 * HOUR)
		expect(clearedSince("AllTime", NOW)).toBe(Number.NEGATIVE_INFINITY)
	})

	it("labels each range", () => {
		expect(CLEAR_RANGES.map(clearRangeLabel)).toEqual(["Last Hour", "Today", "Last 7 Days", "All Time"])
	})
})

describe("forgetHistorySince", () => {
	const history = [
		visit("https://new.example/", NOW - 10),
		visit("https://hour.example/", NOW - HOUR),
		visit("https://morning.example/", new Date(2026, 11, 5, 9).getTime()),
		visit("https://yesterday.example/", NOW - 24 * HOUR),
		visit("https://old.example/", NOW - 30 * 24 * HOUR),
	]
	const left = (since: number) => forgetHistorySince(history, since).map(({ url }) => url)

	it("forgets the pages last visited in the range, the boundary included", () => {
		expect(left(clearedSince("LastHour", NOW))).toEqual([
			"https://morning.example/",
			"https://yesterday.example/",
			"https://old.example/",
		])
		expect(left(clearedSince("Today", NOW))).toEqual([
			"https://yesterday.example/",
			"https://old.example/",
		])
		expect(left(clearedSince("LastWeek", NOW))).toEqual(["https://old.example/"])
		expect(left(clearedSince("AllTime", NOW))).toEqual([])
	})
})
