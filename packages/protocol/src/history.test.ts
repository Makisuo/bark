import { describe, expect, it } from "vitest"
import { describeVisit, type HistoryEntry, MAX_HISTORY, mergeHistory, recordVisit } from "./history.ts"

const page = (url: string, title = "", favicon: string | null = null) => ({ url, title, favicon })

describe("recordVisit", () => {
	it("puts the visit first, once per URL", () => {
		const once = recordVisit([], page("https://a.example/", "A"), 1)
		const twice = recordVisit(
			recordVisit(once, page("https://b.example/", "B"), 2),
			page("https://a.example/"),
			3,
		)
		expect(twice.map((entry) => [entry.url, entry.lastVisit])).toEqual([
			["https://a.example/", 3],
			["https://b.example/", 2],
		])
	})

	it("counts visits, but not a page rewriting its address in place", () => {
		const once = recordVisit([], page("https://a.example/"), 1)
		const twice = recordVisit(once, page("https://a.example/"), 2)
		const rewritten = recordVisit(twice, page("https://a.example/#t=5"), 3, "https://a.example/")
		expect([once, twice, rewritten].map((history) => history[0]?.visits)).toEqual([1, 2, 2])
	})

	it("keeps the title and icon a page had until it says otherwise", () => {
		const first = recordVisit([], page("https://a.example/", "A", "https://a.example/icon.png"), 1)
		expect(recordVisit(first, page("https://a.example/"), 2)[0]).toMatchObject({
			title: "A",
			favicon: "https://a.example/icon.png",
		})
	})

	it("remembers web pages only", () => {
		expect(recordVisit([], page("about:blank"), 1)).toEqual([])
		expect(recordVisit([], page("chrome-extension://abc/popup.html"), 1)).toEqual([])
	})

	it("forgets the oldest past the limit", () => {
		let history: ReadonlyArray<HistoryEntry> = []
		for (let at = 0; at <= MAX_HISTORY; at++)
			history = recordVisit(history, page(`https://${at}.example/`), at)
		expect(history).toHaveLength(MAX_HISTORY)
		expect(history.at(-1)?.url).toBe("https://1.example/")
	})
})

describe("describeVisit", () => {
	it("gives the page its new title in place", () => {
		const history = recordVisit(
			recordVisit([], page("https://a.example/"), 1),
			page("https://b.example/"),
			2,
		)
		const described = describeVisit(history, page("https://a.example/", "A"))
		expect(described.map((entry) => entry.title)).toEqual(["", "A"])
	})

	it("leaves the history as it is for a page not in it, or nothing new", () => {
		const history = recordVisit([], page("https://a.example/", "A"), 1)
		expect(describeVisit(history, page("https://b.example/", "B"))).toBe(history)
		expect(describeVisit(history, page("https://a.example/"))).toBe(history)
	})
})

describe("recordVisit in place of another", () => {
	it("forgets the visit to the same page that it rewrote", () => {
		const first = recordVisit([], page("https://maps.example/map?at=1", "Map"), 1)
		const moved = recordVisit(
			first,
			page("https://maps.example/map?at=2"),
			2,
			"https://maps.example/map?at=1",
		)
		expect(moved.map((entry) => [entry.url, entry.title])).toEqual([
			["https://maps.example/map?at=2", "Map"],
		])
	})
})

describe("mergeHistory", () => {
	const entry = (url: string, lastVisit: number, visits: number, title = ""): HistoryEntry => ({
		url,
		title,
		favicon: null,
		lastVisit,
		visits,
	})

	it("adds what is new in the order of the visits, newest first", () => {
		const mine = [entry("https://b.example/", 20, 1, "B")]
		const merged = mergeHistory(mine, [
			entry("https://c.example/", 30, 4),
			entry("https://a.example/", 10, 2),
		])
		expect(merged.map((each) => each.url)).toEqual([
			"https://c.example/",
			"https://b.example/",
			"https://a.example/",
		])
	})

	it("keeps a page's own title, with the later visit and the higher count", () => {
		const mine = [entry("https://a.example/", 10, 2, "Mine")]
		const merged = mergeHistory(mine, [entry("https://a.example/", 50, 7, "Theirs")])
		expect(merged).toEqual([entry("https://a.example/", 50, 7, "Mine")])
	})

	it("changes nothing when the same history is imported again", () => {
		const theirs = [entry("https://a.example/", 50, 7, "A"), entry("https://b.example/", 40, 1, "B")]
		const once = mergeHistory([], theirs)
		expect(mergeHistory(once, theirs)).toEqual(once)
	})

	it("leaves out what is not a web page, and keeps no more than it remembers", () => {
		expect(mergeHistory([], [entry("chrome://settings/", 1, 1)])).toEqual([])
		const many = Array.from({ length: MAX_HISTORY + 5 }, (_, index) =>
			entry(`https://${index}.example/`, index, 1),
		)
		const merged = mergeHistory([], many)
		expect(merged).toHaveLength(MAX_HISTORY)
		expect(merged[0]?.lastVisit).toBe(MAX_HISTORY + 4)
	})
})
