/** Ported from Cra's `CommandBarDedupeTests`. */
import { describe, expect, it } from "vitest"
import { comparableUrl, type DedupeRow, dedupeKeys, keptRows } from "./palette-dedupe.ts"

const TAB = 2
const PAGE = 0

describe("comparableUrl", () => {
	it.each([
		["https://www.semrush.com/projects/", "https://semrush.com/projects"],
		["https://semrush.com/projects", "https://semrush.com/projects"],
		["https://YouTube.com", "https://youtube.com"],
		["https://www.youtube.com/", "https://youtube.com"],
		["https://www.youtube.com/watch?v=x", "https://youtube.com/watch?v=x"],
		["not a url", "not a url"],
	])("%s compares as %s", (url, compared) => {
		expect(comparableUrl(url)).toBe(compared)
	})
})

describe("dedupeKeys", () => {
	// YouTube's pages share titles, so they also match by host and title.
	it("adds host and title on the sites whose pages share titles", () => {
		expect(dedupeKeys("https://www.youtube.com/?app=desktop", "YouTube")).toEqual([
			"https://youtube.com?app=desktop",
			"www.youtube.com|youtube",
		])
		expect(dedupeKeys("https://example.com/a/", "A")).toEqual(["https://example.com/a"])
	})
})

const row = (url: string, title: string, score: number, priority = PAGE): DedupeRow => ({
	keys: dedupeKeys(url, title),
	score,
	priority,
})

describe("keptRows", () => {
	// Reported on X, 1 Nov 2026: a YouTube history entry outscored the pinned YouTube tab and took its row,
	// so Enter opened a new tab. The tab keeps the row, at the history's score.
	it("keeps the open tab's row for its page, at the best score", () => {
		const rows = [
			row("https://www.youtube.com/", "YouTube", 128),
			{ keys: ["https://youtube.com/feed"], score: 72, priority: PAGE },
			row("https://youtube.com", "YouTube", 100, TAB),
		]
		expect(keptRows(rows)).toEqual([
			{ index: 2, score: 128 },
			{ index: 1, score: 72 },
		])
	})

	// Arc 1.171 hid both address variants of the pinned Semrush tab's page and kept another page.
	it("folds www and trailing-slash variants into the tab", () => {
		const rows = [
			row("https://semrush.com/projects/", "Semrush nowww variant", 110),
			row("https://www.semrush.com/projects", "Semrush noslash variant", 105),
			row("https://www.semrush.com/analytics/", "Semrush analytics control", 90),
			row("https://www.semrush.com/projects/", "Semrush", 100, TAB),
		]
		expect(keptRows(rows).map(({ index }) => index)).toEqual([3, 2])
	})

	it("keeps the best row otherwise, and of two open tabs the better one", () => {
		const pages = [
			{ keys: ["a"], score: 60, priority: PAGE },
			{ keys: ["a"], score: 80, priority: PAGE },
		]
		expect(keptRows(pages).map(({ index }) => index)).toEqual([1])
		const tabs = [
			{ keys: ["a"], score: 90, priority: TAB },
			{ keys: ["a"], score: 95, priority: TAB },
			{ keys: ["a"], score: 99, priority: PAGE },
		]
		expect(keptRows(tabs)).toEqual([{ index: 1, score: 99 }])
	})

	it("joins rows that share a key with each of two others into one page", () => {
		const rows = [
			{ keys: ["a"], score: 1, priority: PAGE },
			{ keys: ["b"], score: 2, priority: PAGE },
			{ keys: ["a", "b"], score: 3, priority: TAB },
		]
		expect(keptRows(rows)).toEqual([{ index: 2, score: 3 }])
	})

	it("keeps nothing of nothing", () => {
		expect(keptRows([])).toEqual([])
	})
})
