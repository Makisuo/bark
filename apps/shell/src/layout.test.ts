import { describe, expect, it } from "vitest"
import { cubicBezier, tabBounds } from "./layout.ts"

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

describe("tabBounds", () => {
	it("fills the window right of the left edge, inset on the other sides", () => {
		expect(tabBounds(1000, 600, 260)).toEqual({ x: 260, y: 8, width: 732, height: 584 })
	})
})
