import { describe, expect, it } from "vitest"
import { PEEK_HEADER_HEIGHT, SIDE_PANEL_HEADER_HEIGHT, SIDE_PANEL_WIDTH, SPLIT_GAP } from "@bark/protocol"
import {
	cubicBezier,
	findBounds,
	sidebarBounds,
	littleArcGrowth,
	littleArcPageBounds,
	peekBounds,
	sidePanelBounds,
	splitBounds,
	tabBounds,
	toastBounds,
	zoomToastBounds,
	windowButtonsOf,
} from "./layout.ts"

describe("windowButtonsOf", () => {
	it("draws the window's buttons off macOS, or none when the user hid them", () => {
		expect(windowButtonsOf({ drawn: true, shown: true, fullScreen: false })).toBe("Windows")
		expect(windowButtonsOf({ drawn: true, shown: false, fullScreen: false })).toBe("Hidden")
		expect(windowButtonsOf({ drawn: true, shown: false, fullScreen: true })).toBe("Hidden")
	})

	it("keeps macOS's traffic lights whatever was chosen, and stands in for them in full screen", () => {
		expect(windowButtonsOf({ drawn: false, shown: false, fullScreen: false })).toBe("System")
		expect(windowButtonsOf({ drawn: false, shown: true, fullScreen: true })).toBe("FullScreen")
	})
})

describe("cubicBezier", () => {
	it("is the identity for the linear curve", () => {
		const linear = cubicBezier(0, 0, 1, 1)
		for (const time of [0.1, 0.25, 0.5, 0.9]) expect(linear(time)).toBeCloseTo(time, 4)
	})

	it("matches CSS ease at its midpoint and pins the ends", () => {
		const ease = cubicBezier(0.25, 0.1, 0.25, 1)
		expect(ease(0.5)).toBeCloseTo(0.8024, 3)
		expect(ease(0)).toBe(0)
		expect(ease(1)).toBe(1)
	})
})

describe("sidebar and tab layout", () => {
	const size = { width: 1000, height: 600 }
	const left = { sidebarSide: "Left", sidebarWidth: 260, addressBar: "Sidebar" } as const
	const right = { ...left, sidebarSide: "Right" } as const

	it("reserves space on the docked side and puts the page below the address bar", () => {
		expect(tabBounds(size, left, 260)).toEqual({ x: 260, y: 8, width: 732, height: 584 })
		expect(tabBounds(size, { ...right, addressBar: "TopBar" }, 260)).toEqual({
			x: 8,
			y: 42,
			width: 732,
			height: 550,
		})
	})

	it("leaves the full-width toolbar above the revealed panel", () => {
		expect(sidebarBounds(size, { ...right, addressBar: "Unified" }, "Docked")).toEqual({
			x: 740,
			y: 42,
			width: 260,
			height: 558,
		})
	})
})

describe("findBounds", () => {
	it("hangs the bar 12px in from the tab's top right, with room for its shadow around it", () => {
		const tab = { x: 260, y: 8, width: 732, height: 584 }
		const bounds = findBounds(tab)
		// The bar is the view less 16px on every side.
		expect(bounds.x + 16 + 340).toBe(tab.x + tab.width - 12)
		expect(bounds.y + 16).toBe(tab.y + 12)
		expect(bounds).toEqual({ x: 624, y: 4, width: 372, height: 76 })
	})

	it("lines the bar up with the left edge of a tab too narrow for it", () => {
		expect(findBounds({ x: 260, y: 8, width: 200, height: 584 }).x).toBe(244)
	})
})

describe("toastBounds", () => {
	it("centres the toast 16px up from the tab's bottom, with room for its shadow around it", () => {
		const tab = { x: 260, y: 8, width: 732, height: 584 }
		const bounds = toastBounds(tab)
		// The toast is the view less 16px on every side.
		expect(bounds.y + 16 + 40).toBe(tab.y + tab.height - 16)
		expect(bounds.x + bounds.width / 2).toBe(tab.x + tab.width / 2)
		expect(bounds).toEqual({ x: 470, y: 520, width: 312, height: 72 })
	})
})

describe("zoomToastBounds", () => {
	it("hangs the zoom readout 12px in from the tab's top right corner, with room for its shadow", () => {
		const tab = { x: 260, y: 8, width: 732, height: 584 }
		const bounds = zoomToastBounds(tab)
		// The readout is the view less 16px on every side.
		expect(bounds.x + bounds.width - 16).toBe(tab.x + tab.width - 12)
		expect(bounds.y + 16).toBe(tab.y + 12)
		expect(bounds).toEqual({ x: 844, y: 4, width: 152, height: 64 })
	})
})

describe("peekBounds", () => {
	it("centres the card over the tab, with the page under its header", () => {
		const { card, page } = peekBounds({ x: 260, y: 8, width: 1000, height: 800 })
		expect(card).toEqual({ x: 308, y: 32, width: 904, height: 752 })
		expect(page).toEqual({
			x: 308,
			y: 32 + PEEK_HEADER_HEIGHT,
			width: 904,
			height: 752 - PEEK_HEADER_HEIGHT,
		})
	})

	it("keeps a wide tab's card to a page's width", () => {
		const { card } = peekBounds({ x: 0, y: 0, width: 2400, height: 1200 })
		expect(card.width).toBe(1180)
		expect(card.x).toBe(610)
	})
})

describe("sidePanelBounds", () => {
	it("docks the panel at the place's right, from its top down, and gives the tabs the rest", () => {
		const { tabs, card, page } = sidePanelBounds({ x: 260, y: 42, width: 1000, height: 800 }, 8)
		expect(tabs).toEqual({ x: 260, y: 42, width: 1000 - SIDE_PANEL_WIDTH - SPLIT_GAP, height: 800 })
		expect(card).toEqual({ x: 1260 - SIDE_PANEL_WIDTH, y: 8, width: SIDE_PANEL_WIDTH, height: 834 })
		expect(page).toEqual({
			x: card.x,
			y: 8 + SIDE_PANEL_HEADER_HEIGHT,
			width: SIDE_PANEL_WIDTH,
			height: 834 - SIDE_PANEL_HEADER_HEIGHT,
		})
	})

	it("leaves the tabs nothing in a place too narrow for both", () => {
		const { tabs, card } = sidePanelBounds({ x: 0, y: 0, width: 200, height: 100 }, 0)
		expect(tabs.width).toBe(0)
		expect(card).toEqual({ x: 0, y: 0, width: 200, height: 100 })
	})
})

describe("littleArcPageBounds", () => {
	it("puts the page under the toolbar, inset from the other edges", () => {
		expect(littleArcPageBounds(960, 700, 40)).toEqual({ x: 8, y: 40, width: 944, height: 652 })
	})
})

describe("littleArcGrowth", () => {
	const from = { x: 400, y: 200, width: 960, height: 700 }
	const to = { x: 0, y: 40, width: 1400, height: 900 }
	const destination = { x: 260, y: 42, width: 1132, height: 850 }

	it("starts as the Little Arc is, its page under the toolbar", () => {
		expect(littleArcGrowth(from, to, 40, destination, 0)).toEqual({
			window: from,
			page: littleArcPageBounds(960, 700, 40),
		})
	})

	it("ends over the main window, its page where the tab will be", () => {
		expect(littleArcGrowth(from, to, 40, destination, 1)).toEqual({
			window: to,
			page: destination,
		})
	})

	it("is in whole points part way", () => {
		const { window, page } = littleArcGrowth(from, to, 40, destination, 0.5)
		expect(window).toEqual({ x: 200, y: 120, width: 1180, height: 800 })
		expect(page).toEqual({ x: 134, y: 41, width: 1038, height: 751 })
	})
})

describe("splitBounds", () => {
	it("lays the panes side by side across the page, a gap between each", () => {
		const area = { x: 260, y: 42, width: 732, height: 550 }
		expect(splitBounds(area, [0.5, 0.5])).toEqual([
			{ x: 260, y: 42, width: 362, height: 550 },
			{ x: 630, y: 42, width: 362, height: 550 },
		])
	})
})
