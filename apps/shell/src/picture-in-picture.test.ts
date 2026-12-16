import type { WindowInFront, WindowSight } from "@bark/engine"
import { describe, expect, it } from "vitest"
import {
	floatsOnLeaving,
	floatsOnLook,
	leavesForNewcomer,
	leftInSight,
	othersToLand,
	outOfSight,
	SLIVER,
} from "./picture-in-picture.ts"

const display = { x: 0, y: 0, width: 1728, height: 1117 }
const second = { x: 1728, y: 0, width: 1920, height: 1080 }
/** Bark's window, filling the main display under the menu bar. */
const frame = { x: 0, y: 33, width: 1728, height: 1084 }

const app = (rect: WindowInFront["frame"], rest: Partial<WindowInFront> = {}): WindowInFront => ({
	frame: rect,
	alpha: 1,
	layer: 0,
	owner: "Finder",
	own: false,
	...rest,
})

const sight = (inFront: ReadonlyArray<WindowInFront>, rest: Partial<WindowSight> = {}): WindowSight => ({
	onScreen: true,
	hidden: false,
	frame,
	inFront,
	displays: [display, second],
	...rest,
})

describe("outOfSight", () => {
	it("keeps a window with nothing in front in sight", () => {
		expect(outOfSight(sight([]))).toBe(false)
	})

	// Bark's bug: the Finder clicked on the second display left Bark's window there to see.
	it("keeps a window in sight when another app is active on another display", () => {
		expect(outOfSight(sight([app(second)]))).toBe(false)
	})

	// Switching to a small app like Messages.
	it("keeps a window in sight under a small window", () => {
		expect(
			outOfSight(sight([app({ x: 400, y: 300, width: 600, height: 500 }, { owner: "Messages" })])),
		).toBe(false)
	})

	it("calls a window covered all over by another app out of sight", () => {
		expect(outOfSight(sight([app(display)]))).toBe(true)
	})

	// With separate Spaces per display, macOS draws a window only on the display holding most of it.
	it("counts only the display holding most of a window that overhangs another", () => {
		const straddling = { x: 200, y: 33, width: 1728, height: 1084 }
		expect(outOfSight(sight([app(display)], { frame: straddling }))).toBe(true)
		expect(outOfSight(sight([app(second)], { frame: straddling }))).toBe(false)
	})

	it("calls it out of sight when apps' windows cover it between them", () => {
		const left = app({ x: 0, y: 0, width: 900, height: 1117 })
		const right = app({ x: 900, y: 0, width: 828, height: 1117 }, { owner: "Terminal" })
		expect(outOfSight(sight([left, right]))).toBe(true)
	})

	// A tiling window manager's 8 pt strip, or a tile moved by a pixel, is nothing watched through.
	it("takes a strip narrower than 12 pt for none, and a 12 pt strip for one", () => {
		const leaving = (strip: number) =>
			outOfSight(sight([app({ x: 0, y: frame.y + strip, width: 1728, height: 1117 })]))
		expect(leaving(8)).toBe(true)
		expect(leaving(SLIVER - 1)).toBe(true)
		expect(leaving(SLIVER)).toBe(false)
		expect(leaving(20)).toBe(false)
	})

	// ⌘F's find bar takes the keys, and Notification Centre, the menu bar and HUDs lie over the display.
	it("lets the Dock, Notification Centre, the menu bar and overlays cover nothing", () => {
		const overlays = [
			app(display, { owner: "Dock", layer: 20 }),
			app(display, { owner: "Notification Center", layer: 21 }),
			app(display, { owner: "Window Server", layer: 25 }),
			app(display, { owner: "GhostWriter", layer: 1000 }),
		]
		expect(outOfSight(sight(overlays))).toBe(false)
		// A floating or modal window of an app still covers.
		expect(outOfSight(sight([app(display, { layer: 3 })]))).toBe(true)
		expect(outOfSight(sight([app(display, { layer: 8 })]))).toBe(true)
	})

	it("lets Bark's own windows and see-through ones cover nothing", () => {
		expect(outOfSight(sight([app(display, { owner: "Bark", own: true })]))).toBe(false)
		expect(outOfSight(sight([app(display, { alpha: 0 })]))).toBe(false)
	})

	it("calls a minimized window, or one on another desktop, out of sight", () => {
		expect(outOfSight(sight([], { onScreen: false }))).toBe(true)
	})

	// AeroSpace parks a left workspace's windows in a corner of the display, a point of them showing.
	it("calls a window off every display but a sliver out of sight", () => {
		expect(
			outOfSight(
				sight([], { frame: { x: 1727, y: 1116, width: 1200, height: 800 }, displays: [display] }),
			),
		).toBe(true)
		expect(leftInSight(sight([], { displays: [] }))).toEqual([frame])
	})
})

describe("floatsOnLook", () => {
	it("floats the video of a window out of sight", () => {
		expect(floatsOnLook(sight([app(display)]), false)).toBe(true)
		expect(floatsOnLook(sight([]), false)).toBe(false)
	})

	// Hiding Bark takes its window off screen, but is not leaving the tab.
	it("leaves the video alone when Bark is hidden", () => {
		expect(floatsOnLook(sight([], { onScreen: false, hidden: true }), true)).toBe(false)
	})

	it("looks again once the window server does not answer, and floats on a second look unanswered", () => {
		expect(floatsOnLook(null, false)).toBe(false)
		expect(floatsOnLook(null, true)).toBe(true)
	})
})

describe("one Picture in Picture at a time", () => {
	it("takes back every other engine's floating video, and leaves Chromium's own to Chromium", () => {
		expect(leavesForNewcomer("WebKit", "Chromium")).toBe(true)
		expect(leavesForNewcomer("Chromium", "WebKit")).toBe(true)
		expect(leavesForNewcomer("WebKit", "WebKit")).toBe(true)
		expect(leavesForNewcomer("Chromium", "Chromium")).toBe(false)
		const floating = [
			{ id: "a", engine: "Chromium" as const },
			{ id: "b", engine: "WebKit" as const },
			{ id: "c", engine: "Chromium" as const },
		]
		expect(othersToLand(floating, { id: "c", engine: "Chromium" })).toEqual(["b"])
		expect(othersToLand(floating, { id: "d", engine: "WebKit" })).toEqual(["a", "b", "c"])
	})
})

describe("floatsOnLeaving", () => {
	// As in Arc, a space switch leaves the video playing in its tab.
	it("floats a video left for another tab, and not for another profile", () => {
		expect(floatsOnLeaving("Tab")).toBe(true)
		expect(floatsOnLeaving("Profile")).toBe(false)
	})
})
