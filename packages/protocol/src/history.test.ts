import { describe, expect, it } from "vitest"
import { describeVisit, type HistoryEntry, MAX_HISTORY, recordVisit } from "./history.ts"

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
