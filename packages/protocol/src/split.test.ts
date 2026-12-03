import { describe, expect, it } from "vitest"
import { dragDivider, evenSizes, normalSizes, paneSpans, withoutPane } from "./split.ts"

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
