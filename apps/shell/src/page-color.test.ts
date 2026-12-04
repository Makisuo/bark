import { describe, expect, it } from "vitest"
import { edgeColorOf } from "./page-color.ts"

/** An RGBA bitmap of `pixels`, each `[r, g, b, a]`. */
const bitmap = (...pixels: ReadonlyArray<readonly [number, number, number, number]>) =>
	Uint8Array.from(pixels.flat())

const repeat = <A>(count: number, value: A): Array<A> => Array.from({ length: count }, () => value)

describe("edgeColorOf", () => {
	it("is the colour most of the edge is", () => {
		const pixels = bitmap(
			...repeat(8, [24, 24, 27, 255] as const),
			...repeat(2, [120, 80, 240, 255] as const),
		)
		expect(edgeColorOf(pixels, "rgba")).toBe("#18181b")
	})

	it("reads Electron's BGRA bitmaps", () => {
		expect(edgeColorOf(bitmap([240, 155, 29, 255]), "bgra")).toBe("#1d9bf0")
	})

	it("counts near shades as one colour, and averages them", () => {
		const pixels = bitmap(
			...repeat(5, [250, 250, 250, 255] as const),
			...repeat(5, [254, 254, 254, 255] as const),
		)
		expect(edgeColorOf(pixels, "rgba")).toBe("#fcfcfc")
	})

	it("gives none when no colour covers half the edge", () => {
		const pixels = bitmap(
			...repeat(4, [255, 0, 0, 255] as const),
			...repeat(3, [0, 255, 0, 255] as const),
			...repeat(3, [0, 0, 255, 255] as const),
		)
		expect(edgeColorOf(pixels, "rgba")).toBeNull()
	})

	it("passes over transparent pixels, and gives none for an edge of nothing else", () => {
		expect(edgeColorOf(bitmap(...repeat(9, [255, 0, 0, 0] as const), [0, 160, 80, 255]), "rgba")).toBe(
			"#00a050",
		)
		expect(edgeColorOf(bitmap([255, 255, 255, 0]), "rgba")).toBeNull()
	})
})
