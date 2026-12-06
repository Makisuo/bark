import { describe, expect, it } from "vitest"
import { paletteOf, type Rgb, toOklch } from "./color.ts"

const SIDE = 16

/** A sample of `fill`, with `patch` painted over its first `count` pixels. */
const sample = (fill: Rgb, patch?: { readonly color: Rgb; readonly count: number }) => {
	const pixels = new Uint8Array(SIDE * SIDE * 4)
	for (let index = 0; index < SIDE * SIDE; index++) {
		const color = patch !== undefined && index < patch.count ? patch.color : fill
		pixels.set([color.r, color.g, color.b, 255], index * 4)
	}
	return { pixels, edge: pixels.slice(0, SIDE * 4), side: SIDE }
}

const WHITE = { r: 255, g: 255, b: 255 }
const INK = { r: 12, g: 12, b: 14 }
const BLUE = { r: 37, g: 99, b: 235 }

describe("toOklch", () => {
	it("puts black and white at the ends of lightness, without colour", () => {
		expect(toOklch({ r: 0, g: 0, b: 0 }).l).toBeCloseTo(0, 3)
		expect(toOklch(WHITE).l).toBeCloseTo(1, 3)
		expect(toOklch(WHITE).c).toBeLessThan(0.001)
	})

	it("finds blue's hue", () => {
		const { h, c } = toOklch(BLUE)
		expect(h).toBeGreaterThan(250)
		expect(h).toBeLessThan(275)
		expect(c).toBeGreaterThan(0.15)
	})
})

describe("paletteOf", () => {
	it("tells a dark shot from a light one", () => {
		expect(paletteOf(sample(WHITE)).dark).toBe(false)
		expect(paletteOf(sample(INK)).dark).toBe(true)
	})

	it("finds the accent in a small patch of colour on a plain page", () => {
		const palette = paletteOf(sample(WHITE, { color: BLUE, count: 8 }))
		expect(palette.accent?.hue).toBeCloseTo(toOklch(BLUE).h, 0)
	})

	it("has no accent for a shot in greys", () => {
		expect(paletteOf(sample(WHITE, { color: { r: 120, g: 120, b: 124 }, count: 40 })).accent).toBeNull()
	})

	it("says whether the top edge is one colour, and which", () => {
		const plain = paletteOf(sample(INK))
		expect(plain.topUniform).toBe(true)
		expect(plain.top).toEqual(INK)
		expect(paletteOf(sample(WHITE, { color: BLUE, count: 5 })).topUniform).toBe(false)
	})

	it("counts clear pixels for nothing", () => {
		const cut = sample(INK)
		for (let index = 0; index < SIDE * SIDE - 4; index++) cut.pixels[index * 4 + 3] = 0
		const palette = paletteOf({ ...cut, pixels: cut.pixels })
		expect(palette.average).toEqual(INK)
	})
})
