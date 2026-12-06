import { describe, expect, it } from "vitest"
import { canvasOf } from "./shot.ts"

describe("canvasOf", () => {
	it("knows where pictures get posted, and the names agents reach for", () => {
		expect(canvasOf("twitter")).toEqual({ width: 1600, height: 900 })
		expect(canvasOf(" X ")).toEqual({ width: 1600, height: 900 })
		expect(canvasOf("square")).toEqual({ width: 1080, height: 1080 })
		expect(canvasOf("9:16")).toEqual({ width: 1080, height: 1920 })
	})

	it("takes a size of one's own, written with x or ×", () => {
		expect(canvasOf("1200x800")).toEqual({ width: 1200, height: 800 })
		expect(canvasOf("1200 × 800")).toEqual({ width: 1200, height: 800 })
	})

	it("wraps the shot when asked to", () => {
		expect(canvasOf("Auto")).toBe("auto")
	})

	it("refuses a size too small or too large to draw, and any other name", () => {
		expect(canvasOf("100x100")).toBeUndefined()
		expect(canvasOf("5000x900")).toBeUndefined()
		expect(canvasOf("billboard")).toBeUndefined()
	})
})
