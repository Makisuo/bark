import { describe, expect, it } from "vitest"
import { layoutOf, outlineOf, type Placement, TILTS } from "./layout.ts"

const twitter = { width: 1600, height: 900 }

const placed = (overrides: Partial<Placement>): Placement => ({
	canvas: twitter,
	card: { width: 1440, height: 900 },
	depth: 0,
	reach: [],
	band: 0,
	padding: 8,
	fit: "contain",
	zoom: 1,
	position: "center",
	offsetX: 0,
	offsetY: 0,
	turn: TILTS.none,
	...overrides,
})

/** The box after its turn, as it is seen on the canvas. */
const seen = (placement: Placement) => {
	const layout = layoutOf(placement)
	const outline = outlineOf(layout.box.width, layout.box.height, placement.turn, layout.depth)
	const middle = {
		x: layout.box.left + layout.box.width / 2,
		y: layout.box.top + layout.box.height / 2,
	}
	return {
		layout,
		left: middle.x + outline.left,
		top: middle.y + outline.top,
		right: middle.x + outline.left + outline.width,
		bottom: middle.y + outline.top + outline.height,
	}
}

describe("outlineOf", () => {
	it("is the rectangle itself when it is not turned", () => {
		expect(outlineOf(400, 200, TILTS.none)).toEqual({ width: 400, height: 200, left: -200, top: -100 })
	})

	it("is wider and shorter than a rectangle turned a quarter round", () => {
		const outline = outlineOf(400, 200, { x: 0, y: 0, z: 90, distance: 3 })
		expect(outline.width).toBeCloseTo(200, 5)
		expect(outline.height).toBeCloseTo(400, 5)
	})
})

describe("outlineOf, of something thick", () => {
	it("is the face alone seen straight on, where the back is hidden behind it", () => {
		expect(outlineOf(400, 200, TILTS.none, 60)).toEqual(outlineOf(400, 200, TILTS.none))
	})

	it("reaches past the face once it is turned, by the back that shows", () => {
		const flat = outlineOf(400, 800, TILTS["iso-right"])
		const thick = outlineOf(400, 800, TILTS["iso-right"], 60)
		expect(thick.height).toBeGreaterThan(flat.height + 20)
		expect(thick.top).toBeCloseTo(flat.top, 5)
	})
})

describe("layoutOf", () => {
	it("fits the shot inside the padding, in the middle", () => {
		const { left, top, right, bottom } = seen(placed({}))
		const room = 0.08 * 900
		expect(top).toBeCloseTo(room, 3)
		expect(bottom).toBeCloseTo(900 - room, 3)
		expect(left).toBeCloseTo(1600 - right, 3)
	})

	it("keeps a band inside the padding too", () => {
		const { top, bottom, layout } = seen(placed({ band: 12 }))
		expect(layout.band).toBe(12)
		expect(top).toBeCloseTo(72, 3)
		expect(bottom).toBeCloseTo(900 - 72, 3)
	})

	it("fits every tilt by its outline as it is seen", () => {
		for (const turn of Object.values(TILTS)) {
			const { left, top, right, bottom } = seen(placed({ turn }))
			expect(left).toBeGreaterThanOrEqual(72 - 0.5)
			expect(top).toBeGreaterThanOrEqual(72 - 0.5)
			expect(right).toBeLessThanOrEqual(1600 - 72 + 0.5)
			expect(bottom).toBeLessThanOrEqual(900 - 72 + 0.5)
		}
	})

	it("fits a thick device with its sides inside the padding", () => {
		for (const turn of Object.values(TILTS)) {
			const { left, top, right, bottom, layout } = seen(
				placed({ card: { width: 419, height: 878 }, depth: 48, turn }),
			)
			expect(layout.depth).toBeCloseTo(48 * layout.scale, 5)
			expect(left).toBeGreaterThanOrEqual(72 - 0.5)
			expect(top).toBeGreaterThanOrEqual(72 - 0.5)
			expect(right).toBeLessThanOrEqual(1600 - 72 + 0.5)
			expect(bottom).toBeLessThanOrEqual(900 - 72 + 0.5)
		}
	})

	it("lets a tall page held to the top bleed off the bottom", () => {
		const { left, top, right, bottom } = seen(
			placed({ card: { width: 1440, height: 6000 }, fit: "width", position: "top" }),
		)
		expect(left).toBeCloseTo(72, 3)
		expect(right).toBeCloseTo(1600 - 72, 3)
		expect(top).toBeCloseTo(72, 3)
		expect(bottom).toBeGreaterThan(900)
	})

	it("holds a zoomed shot to the corner asked for", () => {
		const { left, top, right, bottom } = seen(placed({ zoom: 1.5, position: "bottom-right" }))
		expect(right).toBeCloseTo(1600 - 72, 3)
		expect(bottom).toBeCloseTo(900 - 72, 3)
		expect(left).toBeLessThan(72)
		expect(top).toBeLessThan(72)
	})

	it("nudges by a share of the canvas", () => {
		const still = seen(placed({}))
		const nudged = seen(placed({ offsetX: 10, offsetY: -5 }))
		expect(nudged.left - still.left).toBeCloseTo(160, 3)
		expect(nudged.top - still.top).toBeCloseTo(-45, 3)
	})

	it("leaves a long thin shot as much room as a squarer one, so its shadow is not cut", () => {
		const { left, top, layout } = seen(placed({ canvas: "auto", card: { width: 1200, height: 160 } }))
		expect(left).toBeGreaterThan(30)
		expect(top).toBeCloseTo(left, 3)
		expect(layout.width).toBeGreaterThan(1260)
	})

	it("wraps the shot in a canvas of its own shape", () => {
		const { layout, left, top, right, bottom } = seen(
			placed({ canvas: "auto", card: { width: 800, height: 1600 } }),
		)
		expect(layout.height).toBeGreaterThan(layout.width)
		expect(left).toBeCloseTo(layout.width - right, 0)
		expect(top).toBeCloseTo(layout.height - bottom, 0)
		expect(left).toBeGreaterThan(0)
	})
})
