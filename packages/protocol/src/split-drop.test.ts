import { describe, expect, it } from "vitest"
import {
	type DropScene,
	dropBox,
	LINK_EDGE_BAND,
	linkDropTarget,
	proposeSplitDrop,
	roomForDrop,
	SIDEBAR_DROP_BAND,
	sizesWithPane,
	SplitDropTarget,
} from "./split-drop.ts"
import { SPLIT_GAP, SplitId } from "./split.ts"
import { TabId } from "./index.ts"

const insert = (index: number, orientation: "Horizontal" | "Vertical" = "Horizontal") =>
	SplitDropTarget.cases.Insert.make({ index, orientation })
const replace = (index: number) => SplitDropTarget.cases.Replace.make({ index })

const lone: DropScene = {
	width: 1000,
	height: 600,
	sizes: [1],
	orientation: "Horizontal",
	link: false,
	full: false,
	sidebarLeft: false,
}
const pair: DropScene = { ...lone, sizes: [0.5, 0.5] }
// Two panes of 1000 less the gap: each one's edge band is a fifth of it.
const paneLength = (1000 - SPLIT_GAP) / 2

describe("roomForDrop", () => {
	const [left, right, other] = ["left", "right", "other"].map((id) => TabId.make(id))
	const split = {
		id: SplitId.make("s"),
		tabs: [left!, right!],
		sizes: [0.7, 0.3],
		orientation: "Vertical" as const,
	}

	it("leaves the new pane's place just where the preview is drawn", () => {
		const room = roomForDrop(split, other!, insert(1, "Vertical"))
		expect(room).toEqual({ index: 1, sizes: sizesWithPane([0.7, 0.3], 1), orientation: "Vertical" })
		expect(roomForDrop(undefined, other!, insert(0, "Vertical"))).toEqual({
			index: 0,
			sizes: [0.5, 0.5],
			orientation: "Vertical",
		})
	})

	it("makes none for a pane replaced, one of the split's own moved, or no drop", () => {
		expect(roomForDrop(split, other!, replace(0))).toBeUndefined()
		expect(roomForDrop(split, left!, insert(2, "Vertical"))).toBeUndefined()
		expect(roomForDrop(split, other!, null)).toBeUndefined()
	})
})

describe("proposeSplitDrop on a page on its own", () => {
	it("opens the region on the side of the nearest edge, stacked at the top or bottom", () => {
		expect(proposeSplitDrop(lone, 50, 300, null)).toEqual(insert(0))
		expect(proposeSplitDrop(lone, 950, 300, null)).toEqual(insert(1))
		expect(proposeSplitDrop(lone, 500, 30, null)).toEqual(insert(0, "Vertical"))
		expect(proposeSplitDrop(lone, 500, 580, null)).toEqual(insert(1, "Vertical"))
	})

	it("leaves the band next to a docked sidebar to the sidebar", () => {
		const docked = { ...lone, sidebarLeft: true }
		expect(proposeSplitDrop(docked, SIDEBAR_DROP_BAND - 1, 300, null)).toBeUndefined()
		expect(proposeSplitDrop(docked, SIDEBAR_DROP_BAND + 10, 300, null)).toEqual(insert(0))
	})

	it("holds a preview through a small reversal and clears it in the middle", () => {
		// The right edge holds farther into the page than it opens.
		expect(proposeSplitDrop(lone, 700, 300, insert(1))).toEqual(insert(1))
		expect(proposeSplitDrop(lone, 700, 300, null)).toBeUndefined()
		expect(proposeSplitDrop(lone, 600, 300, insert(1))).toBeUndefined()
		expect(proposeSplitDrop(lone, 500, 300, null)).toBeUndefined()
		// Moving up switches to a stacked layout.
		expect(proposeSplitDrop(lone, 600, 20, insert(1))).toEqual(insert(0, "Vertical"))
		// Off the region, the nearest edge decides again.
		expect(proposeSplitDrop(lone, 100, 300, insert(1))).toEqual(insert(0))
	})

	it("takes a link only near an edge, so the page keeps it elsewhere", () => {
		const link = { ...lone, link: true }
		expect(proposeSplitDrop(link, 500, 300, null)).toBeUndefined()
		expect(proposeSplitDrop(link, LINK_EDGE_BAND - 1, 300, null)).toEqual(insert(0))
		expect(proposeSplitDrop(link, 500, 600 - LINK_EDGE_BAND + 1, null)).toEqual(insert(1, "Vertical"))
	})

	it("offers nothing off the page", () => {
		expect(proposeSplitDrop(lone, -1, 300, null)).toBeUndefined()
		expect(proposeSplitDrop(lone, 500, 601, null)).toBeUndefined()
	})
})

describe("proposeSplitDrop on a split", () => {
	it("inserts at a pane's ends and in the gap, and replaces it in the middle", () => {
		expect(proposeSplitDrop(pair, 50, 300, null)).toEqual(insert(0))
		expect(proposeSplitDrop(pair, paneLength - 10, 300, null)).toEqual(insert(1))
		expect(proposeSplitDrop(pair, paneLength + SPLIT_GAP / 2, 300, null)).toEqual(insert(1))
		expect(proposeSplitDrop(pair, 990, 300, null)).toEqual(insert(2))
		expect(proposeSplitDrop(pair, 250, 300, null)).toEqual(replace(0))
		expect(proposeSplitDrop(pair, 750, 300, null)).toEqual(replace(1))
	})

	it("keeps the split's direction: a pane's top and bottom replace it", () => {
		expect(proposeSplitDrop(pair, 250, 5, null)).toEqual(replace(0))
		expect(proposeSplitDrop(pair, 250, 595, null)).toEqual(replace(0))
	})

	it("runs along a stacked split's height", () => {
		const stacked = { ...pair, orientation: "Vertical" as const }
		expect(proposeSplitDrop(stacked, 500, 20, null)).toEqual(insert(0, "Vertical"))
		expect(proposeSplitDrop(stacked, 500, 580, null)).toEqual(insert(2, "Vertical"))
		expect(proposeSplitDrop(stacked, 20, 150, null)).toEqual(replace(0))
	})

	it("takes no more panes when full, but still replaces one", () => {
		const full = { ...pair, full: true }
		expect(proposeSplitDrop(full, 50, 300, null)).toBeUndefined()
		expect(proposeSplitDrop(full, 250, 300, null)).toEqual(replace(0))
	})

	it("takes a link only at a pane's edge, never in its middle", () => {
		const link = { ...pair, link: true }
		expect(proposeSplitDrop(link, 30, 300, null)).toEqual(insert(0))
		expect(proposeSplitDrop(link, LINK_EDGE_BAND + 10, 300, null)).toBeUndefined()
		expect(proposeSplitDrop(link, 250, 300, null)).toBeUndefined()
	})
})

describe("dropBox", () => {
	it("is half a lone page for its region, and a pane's place for a replace", () => {
		expect(dropBox(lone, insert(1))).toEqual({ x: 504, y: 0, width: 496, height: 600 })
		expect(dropBox(lone, insert(0, "Vertical"))).toEqual({ x: 0, y: 0, width: 1000, height: 296 })
		expect(dropBox(pair, replace(1))).toEqual({ x: 504, y: 0, width: 496, height: 600 })
	})

	it("gives the new pane an even share among the panes", () => {
		const box = dropBox(pair, insert(1))
		expect(box?.width).toBeCloseTo((1000 - 2 * SPLIT_GAP) / 3, 0)
	})
})

describe("sizesWithPane", () => {
	it("gives the new pane 1/(n+1) and the others their proportions of the rest", () => {
		const [a, b, c] = sizesWithPane([0.6, 0.4], 1)
		expect(a).toBeCloseTo(0.4)
		expect(b).toBeCloseTo(1 / 3)
		expect(c).toBeCloseTo(0.4 * (2 / 3))
	})
})

describe("linkDropTarget", () => {
	const scene = {
		width: 1000,
		height: 600,
		sizes: [0.5, 0.5],
		orientation: "Horizontal" as const,
		full: false,
	}
	const page = { width: 496, height: 600 }

	it("opens beside the pane, on the side of the half the drop is in", () => {
		expect(linkDropTarget(scene, 1, { ...page, x: 10, y: 300 })).toEqual(insert(1))
		expect(linkDropTarget(scene, 1, { ...page, x: 486, y: 300 })).toEqual(insert(2))
		// At an edge across the split, its top or bottom, the split keeps its direction.
		expect(linkDropTarget(scene, 0, { ...page, x: 100, y: 20 })).toEqual(insert(0))
		expect(linkDropTarget(scene, 0, { ...page, x: 400, y: 590 })).toEqual(insert(1))
	})

	it("takes the page's band in its own pixels, as the page does, however narrow or zoomed", () => {
		// Zoomed to 200 %: the page is 248 of its pixels wide, and 55 of them are within the band.
		expect(linkDropTarget(scene, 0, { width: 248, height: 300, x: 55, y: 150 })).toEqual(insert(0))
		expect(linkDropTarget(scene, 0, { width: 248, height: 300, x: 124, y: 150 })).toBeUndefined()
	})

	it("stacks or sides a lone page by its nearest edge", () => {
		const lonePage = { ...scene, sizes: [1] }
		expect(linkDropTarget(lonePage, 0, { width: 1000, height: 600, x: 500, y: 590 })).toEqual(
			insert(1, "Vertical"),
		)
		expect(linkDropTarget(lonePage, 0, { width: 1000, height: 600, x: 5, y: 300 })).toEqual(insert(0))
	})

	it("offers nothing in the middle, with no room or for no pane", () => {
		expect(linkDropTarget(scene, 0, { ...page, x: 248, y: 300 })).toBeUndefined()
		expect(linkDropTarget({ ...scene, full: true }, 0, { ...page, x: 5, y: 300 })).toBeUndefined()
		expect(linkDropTarget(scene, 4, { ...page, x: 5, y: 300 })).toBeUndefined()
	})
})
