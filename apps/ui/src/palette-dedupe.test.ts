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
			{ ...row("https://youtube.com", "YouTube", 100, TAB), tab: true },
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
			{ ...row("https://www.semrush.com/projects/", "Semrush", 100, TAB), tab: true },
		]
		expect(keptRows(rows).map(({ index }) => index)).toEqual([3, 2])
	})

	it("keeps the best of rows of one priority", () => {
		const pages = [
			{ keys: ["a"], score: 60, priority: PAGE },
			{ keys: ["a"], score: 80, priority: PAGE },
		]
		expect(keptRows(pages).map(({ index }) => index)).toEqual([1])
	})

	// Fable's review of #91: two tabs on one page (after Duplicate), or two untitled Google Docs, are two
	// rows; the page in the history folds into the first.
	it("keeps every open tab, however much two of them share", () => {
		const tabs = [
			{ keys: ["a"], score: 90, priority: TAB, tab: true },
			{ keys: ["a"], score: 95, priority: TAB, tab: true },
			{ keys: ["a"], score: 99, priority: PAGE },
		]
		expect(keptRows(tabs)).toEqual([
			{ index: 0, score: 99 },
			{ index: 1, score: 95 },
		])
		const docs = [
			row("https://docs.google.com/document/d/AAA", "Untitled document", 50, TAB),
			row("https://docs.google.com/document/d/BBB", "Untitled document", 50, TAB),
		].map((each) => ({ ...each, tab: true }))
		expect(keptRows(docs).map(({ index }) => index)).toEqual([0, 1])
	})

	it("folds the history into an archived tab, and into an open one only by the open tab's own keys", () => {
		const archived = [
			{ keys: ["a"], score: 10, priority: PAGE },
			{ keys: ["a"], score: 20, priority: 1 },
		]
		expect(keptRows(archived)).toEqual([{ index: 1, score: 20 }])
		// The archived row folds into the tab by "b"; the history's row shares only "a" with it, which the
		// tab never claimed, so it is another page (Fable's re-check of #91).
		const rows = [...archived.slice(0, 1), { keys: ["a", "b"], score: 20, priority: 1 }]
		expect(keptRows([...rows, { keys: ["b"], score: 30, priority: TAB, tab: true }])).toEqual([
			{ index: 0, score: 10 },
			{ index: 2, score: 30 },
		])
	})

	it("joins rows that share a key with each of two others into one page", () => {
		const rows = [
			{ keys: ["a"], score: 1, priority: PAGE },
			{ keys: ["b"], score: 2, priority: PAGE },
			{ keys: ["a", "b"], score: 3, priority: TAB, tab: true },
		]
		expect(keptRows(rows)).toEqual([{ index: 2, score: 3 }])
	})

	// Fable's re-check of #91: the active tab claims its page by address alone, and the history's row of that
	// page, folded into it, must not claim the page's title for it.
	it.each([
		["the tab's page newest", ["a", "b"]],
		["the other page newest", ["b", "a"]],
	])("keeps another page of the tab's page's title, with %s", (_, newest) => {
		const page = (id: string) => ({ keys: [`url:${id}`, "title:Untitled"], score: 1, priority: PAGE })
		const rows = [...newest.map(page), { keys: ["url:a"], score: 1, priority: TAB, tab: true }]
		const kept = keptRows(rows).map(({ index }) => index)
		expect(kept).toContain(2)
		expect(kept).toContain(newest.indexOf("b"))
		expect(kept).toHaveLength(2)
	})

	it("keeps nothing of nothing", () => {
		expect(keptRows([])).toEqual([])
	})
})
