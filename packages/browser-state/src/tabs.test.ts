import { TabId, type TabZone } from "@bark/protocol"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
	gatherTabs,
	MAX_CLOSED_TABS,
	moveTab,
	MAX_SAVED_HISTORY,
	moveTabs,
	type Placed,
	placedIn,
	placeInZone,
	SavedTabs,
	sidebarOrder,
	trimHistory,
	withClosed,
	withoutTab,
} from "./tabs.ts"

const tab = (id: string, zone: TabZone): Placed => ({ id: TabId.make(id), zone })
const withZone = (placed: Placed, zone: TabZone): Placed => ({ ...placed, zone })
const ids = (tabs: ReadonlyArray<Placed>) => tabs.map((placed) => `${placed.zone[0]}:${placed.id}`)

const start = [tab("a", "Today"), tab("f", "Favorite"), tab("b", "Today"), tab("p", "Pinned")]

describe("sidebarOrder", () => {
	it("groups by zone and keeps the order within each", () => {
		expect(ids(sidebarOrder(start))).toEqual(["F:f", "P:p", "T:a", "T:b"])
	})
})

describe("moveTabs", () => {
	const order = [
		tab("p", "Pinned"),
		tab("a", "Today"),
		tab("b", "Today"),
		tab("c", "Today"),
		tab("d", "Today"),
	]
	const split = [TabId.make("b"), TabId.make("c")]

	it("moves a split down its zone as one, counting the place among the tabs not moving", () => {
		expect(ids(moveTabs(order, split, "Today", 2, withZone))).toEqual(["P:p", "T:a", "T:d", "T:b", "T:c"])
	})

	it("pins a split together at the end of Pinned", () => {
		expect(ids(moveTabs(order, split, "Pinned", 9, withZone))).toEqual([
			"P:p",
			"P:b",
			"P:c",
			"T:a",
			"T:d",
		])
	})
})

describe("gatherTabs", () => {
	it("brings a split's tabs next to each other where its first one is, in the split's order", () => {
		const order = [tab("a", "Today"), tab("b", "Today"), tab("c", "Today"), tab("p", "Pinned")]
		const gathered = gatherTabs(
			order,
			[TabId.make("c"), TabId.make("a")],
			"Today",
			TabId.make("a"),
			withZone,
		)
		expect(ids(gathered)).toEqual(["P:p", "T:c", "T:a", "T:b"])
	})

	it("brings a tab from another zone into the split's", () => {
		const order = [tab("p", "Pinned"), tab("a", "Today"), tab("b", "Today")]
		const gathered = gatherTabs(
			order,
			[TabId.make("b"), TabId.make("p")],
			"Today",
			TabId.make("b"),
			withZone,
		)
		expect(ids(gathered)).toEqual(["T:a", "T:b", "T:p"])
	})
})

describe("moveTab", () => {
	it("reorders within a zone", () => {
		expect(ids(moveTab(start, TabId.make("b"), "Today", 0, withZone))).toEqual([
			"F:f",
			"P:p",
			"T:b",
			"T:a",
		])
	})

	it("pins a Today tab at the end of Pinned", () => {
		expect(ids(moveTab(start, TabId.make("a"), "Pinned", 9, withZone))).toEqual([
			"F:f",
			"P:p",
			"P:a",
			"T:b",
		])
	})

	it("moves a tab into an empty zone ahead of the zones after it", () => {
		const noPinned = [tab("a", "Today"), tab("f", "Favorite")]
		expect(ids(moveTab(noPinned, TabId.make("a"), "Pinned", 0, withZone))).toEqual(["F:f", "P:a"])
		expect(ids(moveTab([tab("a", "Today")], TabId.make("a"), "Favorite", 0, withZone))).toEqual(["F:a"])
	})

	it("leaves the order alone for an unknown tab", () => {
		expect(ids(moveTab(start, TabId.make("z"), "Today", 0, withZone))).toEqual([
			"F:f",
			"P:p",
			"T:a",
			"T:b",
		])
	})
})

describe("withoutTab", () => {
	const order = [tab("a", "Today"), tab("b", "Today"), tab("c", "Today")]

	it("makes the tab at the closed one's place active", () => {
		const after = withoutTab(order, TabId.make("b"), TabId.make("b"))
		expect(ids(after.order)).toEqual(["T:a", "T:c"])
		expect(after.activeTabId).toBe("c")
	})

	it("falls back to the tab before when the last one closes", () => {
		expect(withoutTab(order, TabId.make("c"), TabId.make("c")).activeTabId).toBe("b")
	})

	it("keeps the active tab when another closes", () => {
		expect(withoutTab(order, TabId.make("a"), TabId.make("c")).activeTabId).toBe("a")
	})

	it("leaves no active tab when the only one closes", () => {
		const after = withoutTab([tab("a", "Today")], TabId.make("a"), TabId.make("a"))
		expect(after.order).toEqual([])
		expect(after.activeTabId).toBeNull()
	})

	// promise: crash-closed-tab-twice
	it("changes nothing when the tab is already gone, so closing twice is harmless", () => {
		const once = withoutTab(order, TabId.make("b"), TabId.make("b"))
		const twice = withoutTab(once.order, once.activeTabId, TabId.make("b"))
		expect(twice.order).toEqual(once.order)
		expect(twice.activeTabId).toBe("c")
		// A close of the active tab that arrives once it is gone keeps it active, not the tab at no place.
		expect(withoutTab(order, TabId.make("z"), TabId.make("z"))).toEqual({
			order,
			activeTabId: "z",
		})
	})
})

describe("SavedTabs", () => {
	const decode = Schema.decodeUnknownSync(Schema.fromJsonString(SavedTabs))

	it("reads a sidebar.json from before titles and icons were kept", () => {
		expect(decode(`[{"url":"https://a.example","zone":"Pinned"}]`)).toEqual([
			{ url: "https://a.example", zone: "Pinned" },
		])
	})

	it("keeps a sleeping tab's title and icon", () => {
		const saved = `[{"url":"https://a.example","zone":"Favorite","title":"A","favicon":null}]`
		expect(decode(saved)).toEqual([
			{ url: "https://a.example", zone: "Favorite", title: "A", favicon: null },
		])
	})

	it("keeps a tab's group, split and Back and Forward", () => {
		const saved = {
			url: "https://a.example/2",
			zone: "Today" as const,
			group: { id: "g", name: "Research", color: "Blue" as const, collapsed: true },
			split: { id: "s", size: 0.5 },
			history: { entries: [{ url: "https://a.example/1", title: "1" }], index: 0 },
		}
		expect(decode(JSON.stringify([saved]))).toEqual([saved])
	})

	it("keeps a Today tab with when it was last seen, and which tab was on screen", () => {
		const saved = `[{"url":"https://a.example","zone":"Today","lastShown":1700000000000,"active":true}]`
		expect(decode(saved)).toEqual([
			{ url: "https://a.example", zone: "Today", lastShown: 1700000000000, active: true },
		])
	})
})

describe("placeInZone", () => {
	it("finds the tab's zone and its place among that zone's tabs", () => {
		expect(placeInZone(start, TabId.make("b"))).toEqual({ zone: "Today", index: 1 })
		expect(placeInZone(start, TabId.make("p"))).toEqual({ zone: "Pinned", index: 0 })
		expect(placeInZone(start, TabId.make("x"))).toBeUndefined()
	})

	it("is where moveTab puts the tab back once it was taken out", () => {
		const place = placeInZone(start, TabId.make("a"))
		const without = withoutTab(start, null, TabId.make("a")).order
		const back = moveTab(
			[...without, tab("a", "Today")],
			TabId.make("a"),
			"Today",
			place?.index ?? 0,
			withZone,
		)
		expect(ids(back)).toEqual(ids(sidebarOrder(start)))
	})
})

describe("withClosed", () => {
	it("puts the closed tab on top and forgets the oldest past the limit", () => {
		let stack: Array<number> = []
		for (let closed = 0; closed <= MAX_CLOSED_TABS; closed++) stack = withClosed(stack, closed)
		expect(stack).toHaveLength(MAX_CLOSED_TABS)
		expect(stack.at(0)).toBe(1)
		expect(stack.at(-1)).toBe(MAX_CLOSED_TABS)
	})
})

describe("trimHistory", () => {
	const page = (n: number) => ({ url: `https://a.example/${n}`, title: `${n}` })

	it("keeps a short history as it is, without the page state Chromium adds", () => {
		const entries = [{ ...page(0), pageState: "state" }, page(1)]
		expect(trimHistory({ entries, index: 1 })).toEqual({ entries: [page(0), page(1)], index: 1 })
	})

	it("keeps the pages either side of the current one, which it still points at", () => {
		const entries = Array.from({ length: MAX_SAVED_HISTORY * 3 }, (_, n) => page(n))
		const at = MAX_SAVED_HISTORY + 10
		const trimmed = trimHistory({ entries, index: at })
		expect(trimmed?.entries).toHaveLength(MAX_SAVED_HISTORY * 2 + 1)
		expect(trimmed?.entries[trimmed.index]).toEqual(page(at))
	})

	it("keeps nothing of a history whose index is outside it", () => {
		expect(trimHistory({ entries: [page(0)], index: 1 })).toBeUndefined()
		expect(trimHistory({ entries: [], index: 0 })).toBeUndefined()
	})
})

describe("placedIn", () => {
	it("finds a tab's row in the order asked about, not in one it was in before", () => {
		const before = [tab("a", "Pinned"), tab("b", "Today")]
		expect(placedIn(before, TabId.make("b"))).toBe(before[1])
		expect(placedIn(before, TabId.make("c"))).toBeUndefined()
		const after = moveTab(before, TabId.make("b"), "Pinned", 0, withZone)
		expect(placedIn(after, TabId.make("b"))?.zone).toBe("Pinned")
		expect(placedIn(before, TabId.make("b"))?.zone).toBe("Today")
		expect(placedIn(withoutTab(after, null, TabId.make("a")).order, TabId.make("a"))).toBeUndefined()
	})
})
