import { describe, expect, it } from "vitest"
import {
	applyHistoryUpdate,
	describeVisit,
	type HistoryEntry,
	historyUpdate,
	MAX_HISTORY,
	mergeHistory,
	recordVisit,
} from "./history.ts"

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

describe("historyUpdate", () => {
	const at = (n: number) => ({
		url: `https://a.example/${n}`,
		title: `Page ${n}`,
		favicon: null,
		lastVisit: 1000 - n,
	})
	const pages = Array.from({ length: 50 }, (_, n) => at(n))
	const whole = historyUpdate(null, pages)

	it("sends a whole history to a view that holds none, and only the page visited after it", () => {
		expect(whole.update).toBe(pages)
		const visited = recordVisit(pages, page("https://new.example/", "New"), 2000)
		expect(historyUpdate(whole.held, visited).update).toEqual({
			revision: 1,
			parts: [[visited[0]], { from: 0, count: 50 }],
		})
	})

	it("keeps the very entries it did not send, which the palette keeps what it worked out by", () => {
		const visited = recordVisit(pages, page("https://a.example/20"), 2000)
		const { update } = historyUpdate(whole.held, visited)
		const applied = applyHistoryUpdate(whole.held, update)
		expect(applied?.history).toEqual(visited)
		expect(applied?.history[1]).toBe(pages[0])
		expect(applied?.history.at(-1)).toBe(pages.at(-1))
	})

	it("starts over with a whole one when nothing was kept, as another profile's history", () => {
		const other = pages.map((entry) => ({ ...entry }))
		expect(historyUpdate(whole.held, other).update).toBe(other)
		expect(historyUpdate(whole.held, []).update).toEqual([])
	})

	it("refuses changes to a history the view does not hold", () => {
		const once = historyUpdate(whole.held, recordVisit(pages, page("https://b.example/"), 2000))
		const twice = historyUpdate(
			once.held,
			recordVisit(once.held.history, page("https://c.example/"), 3000),
		)
		expect(applyHistoryUpdate(undefined, once.update)).toBeUndefined()
		expect(applyHistoryUpdate(whole.held, twice.update)).toBeUndefined()
		expect(
			applyHistoryUpdate(whole.held, { revision: 1, parts: [{ from: 40, count: 11 }] }),
		).toBeUndefined()
		expect(
			applyHistoryUpdate(applyHistoryUpdate(whole.held, once.update), twice.update)?.history,
		).toEqual(twice.held.history)
	})

	it("says any change to a history: pages visited, described, forgotten, merged and moved", () => {
		let held = whole.held
		let view = applyHistoryUpdate(undefined, whole.update)
		const steps: ReadonlyArray<(history: typeof held.history) => typeof held.history> = [
			(history) => recordVisit(history, page("https://a.example/49", "Last"), 5000),
			(history) => describeVisit(history, page("https://a.example/7", "Seven")),
			(history) => history.filter((_, index) => index % 3 !== 0),
			(history) => mergeHistory(history, [at(900), { ...at(12), lastVisit: 9000 }]),
			(history) => [...history].reverse(),
			(history) => recordVisit(history, page("https://a.example/8#x"), 9900, "https://a.example/8"),
			(history) => history.slice(0, 3),
		]
		for (const step of steps) {
			const next = step(held.history)
			const sent = historyUpdate(held, next)
			held = sent.held
			view = applyHistoryUpdate(view, sent.update)
			expect(view?.history).toEqual(next)
		}
	})
})
