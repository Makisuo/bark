import { describe, expect, it } from "vitest"
import {
	dragDivider,
	evenSizes,
	expandedSizes,
	flipped,
	MIN_PANE_LENGTH,
	normalSizes,
	paneMinimum,
	paneSpans,
	SPLIT_GAP,
	swappedTabs,
	withoutPane,
} from "./split.ts"

describe("normalSizes", () => {
	it("scales the shares to add up to 1", () => {
		expect(normalSizes([2, 1, 1], 3)).toEqual([0.5, 0.25, 0.25])
	})

	it("evens out shares of the wrong count or with one that is not positive", () => {
		expect(normalSizes([0.5, 0.5], 3)).toEqual(evenSizes(3))
		expect(normalSizes([0.5, 0, 0.5], 3)).toEqual(evenSizes(3))
		expect(normalSizes([Number.NaN, 1], 2)).toEqual([0.5, 0.5])
	})
})

describe("withoutPane", () => {
	it("lets the others grow into the closed pane's room in proportion", () => {
		const [a, b] = withoutPane([0.5, 0.25, 0.25], 0)
		expect(a).toBeCloseTo(0.5)
		expect(b).toBeCloseTo(0.5)
		const [c, d] = withoutPane([0.25, 0.25, 0.5], 1)
		expect(c).toBeCloseTo(1 / 3)
		expect(d).toBeCloseTo(2 / 3)
	})
})

describe("dragDivider", () => {
	it("moves the share between the two panes beside the divider only", () => {
		const sizes = dragDivider([0.25, 0.25, 0.5], 1, 0.1, 0.1)
		expect(sizes[0]).toBe(0.25)
		expect(sizes[1]).toBeCloseTo(0.35)
		expect(sizes[2]).toBeCloseTo(0.4)
	})

	it("stops where either pane would go under the narrowest", () => {
		expect(dragDivider([0.5, 0.5], 0, 0.6, 0.2)).toEqual([0.8, 0.2])
		expect(dragDivider([0.5, 0.5], 0, -0.6, 0.2)).toEqual([0.2, 0.8])
	})

	it("does not push a pane already under the narrowest further under it", () => {
		expect(dragDivider([0.1, 0.9], 0, -0.05, 0.2)).toEqual([0.1, 0.9])
	})

	it("ignores a divider past the last pane", () => {
		expect(dragDivider([0.5, 0.5], 1, 0.1, 0.1)).toEqual([0.5, 0.5])
	})
})

describe("paneSpans", () => {
	it("fills the width exactly, with the gap between each pane", () => {
		const spans = paneSpans(100, 1003, evenSizes(3), 8)
		expect(spans.map(({ x }) => x)).toEqual([100, 437, 774])
		const last = spans.at(-1)!
		expect(last.x + last.width).toBe(1103)
		expect(spans.reduce((sum, { width }) => sum + width, 0)).toBe(1003 - 16)
	})

	it("gives each pane its share of what the gaps leave", () => {
		expect(paneSpans(0, 408, [0.75, 0.25], 8)).toEqual([
			{ x: 0, width: 300 },
			{ x: 308, width: 100 },
		])
	})
})

describe("flipped", () => {
	it("turns side by side into stacked and back", () => {
		expect(flipped("Horizontal")).toBe("Vertical")
		expect(flipped("Vertical")).toBe("Horizontal")
	})
})

describe("expandedSizes", () => {
	// Arc 1.172.2, a 1708 pt content area: 849 | 849 became 220 | 1478.
	it("leaves every other pane the shortest a pane can be, as Arc measured", () => {
		const room = 1708 - 10
		const sizes = expandedSizes(2, 1, room, MIN_PANE_LENGTH)
		const spans = paneSpans(0, 1708, sizes, 10)
		expect(spans.map((span) => span.width)).toEqual([220, 1478])
	})

	it("gives the focused pane what three leave, whichever it is", () => {
		const room = 1708 - 20
		expect(
			paneSpans(0, 1708, expandedSizes(3, 1, room, MIN_PANE_LENGTH), 10).map((s) => s.width),
		).toEqual([220, 1248, 220])
		expect(
			paneSpans(0, 1708, expandedSizes(3, 0, room, MIN_PANE_LENGTH), 10).map((s) => s.width),
		).toEqual([1248, 220, 220])
	})

	it("evens the panes out when there is no room for the shortest", () => {
		expect(expandedSizes(3, 0, 600, 220)).toEqual(evenSizes(3))
		expect(expandedSizes(2, 5, 1000, 220)).toEqual(evenSizes(2))
	})
})

describe("swappedTabs", () => {
	it("trades the two tabs' places and leaves the rest", () => {
		expect(swappedTabs(["a", "b", "c"], "a", "c")).toEqual(["c", "b", "a"])
	})

	it("refuses a tab that is not in the split, or the same tab twice", () => {
		expect(swappedTabs(["a", "b"], "a", "z")).toBeUndefined()
		expect(swappedTabs(["a", "b"], "a", "a")).toBeUndefined()
	})
})

describe("paneMinimum", () => {
	it("keeps Arc's 220 wherever every pane fits it", () => {
		expect(paneMinimum(1164, 3)).toBe(MIN_PANE_LENGTH)
		expect(paneMinimum(1700, 4)).toBe(MIN_PANE_LENGTH)
	})

	it("lets four panes stacked in a window 860 tall still be dragged and expanded", () => {
		// 860 less three gaps of 8 is 836: an even share is 209, under Arc's 220.
		const room = 860 - 3 * SPLIT_GAP
		const min = paneMinimum(room, 4)
		expect(min).toBe(room / 8)
		const even = [0.25, 0.25, 0.25, 0.25]
		const dragged = dragDivider(even, 0, 0.05, min / room)
		expect(dragged[0]).toBeCloseTo(0.3)
		expect(dragged[1]).toBeCloseTo(0.2)
		const expanded = expandedSizes(4, 1, room, min)
		expect(expanded[1]).toBeCloseTo(1 - 3 / 8)
		expect(expanded[0]).toBeCloseTo(1 / 8)
	})
})
