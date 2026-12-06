import { describe, expect, it } from "vitest"
import { passesOf, ratioOf } from "./draw.ts"
import type { StageSpec } from "./spec.ts"

const spec: StageSpec = {
	width: 1600,
	height: 900,
	ratio: 2,
	origin: { x: 800, y: 450 },
	eye: 3000,
	turn: { x: 46, y: 0, z: 30 },
	model: { kind: "sheet", width: 900, height: 560, corner: 12, depth: 7, finish: "light" },
	aperture: 0,
	focus: 0,
	bloom: 0,
	haze: 0,
	fringe: 0,
	sheen: 0,
}

describe("ratioOf", () => {
	it("draws as fine as asked while that fits, and coarser past it", () => {
		expect(ratioOf(spec)).toBe(2)
		const large = { width: 4096, height: 4096, ratio: 3 }
		expect(ratioOf(large)).toBeLessThan(3)
		expect(4096 * 4096 * ratioOf(large) ** 2).toBeLessThanOrEqual(9_000_001)
	})
})

describe("passesOf", () => {
	it("draws a sharp picture a few times over, to smooth its edges", () => {
		expect(passesOf(spec, 200, -200)).toBe(20)
	})

	it("draws a blurred one more often the wider its blur, and never without end", () => {
		const soft = passesOf({ ...spec, aperture: 60 }, 200, -200)
		const softer = passesOf({ ...spec, aperture: 120 }, 200, -200)
		expect(soft).toBeGreaterThan(20)
		expect(softer).toBeGreaterThan(soft)
		expect(passesOf({ ...spec, aperture: 5000 }, 200, -200)).toBe(360)
	})
})
