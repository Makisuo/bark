import { describe, expect, it } from "vitest"
import { largestIcoImage, mainColorOf, svgColorOf } from "./favicon-color.ts"

/** An RGBA bitmap of `pixels`, each `[r, g, b, a]`. */
const bitmap = (...pixels: ReadonlyArray<readonly [number, number, number, number]>) =>
	Uint8Array.from(pixels.flat())

const repeat = <A>(count: number, value: A): Array<A> => Array.from({ length: count }, () => value)

describe("mainColorOf", () => {
	it("picks the vivid hue that covers most of the icon", () => {
		const pixels = bitmap(
			...repeat(10, [29, 155, 240, 255] as const),
			...repeat(3, [240, 60, 40, 255] as const),
		)
		expect(mainColorOf(pixels, "rgba")).toBe("#1d9bf0")
	})

	it("reads Electron's BGRA bitmaps", () => {
		expect(mainColorOf(bitmap([240, 155, 29, 255]), "bgra")).toBe("#1d9bf0")
	})

	it("passes over transparent pixels", () => {
		const pixels = bitmap(...repeat(20, [255, 0, 0, 0] as const), [0, 160, 80, 255])
		expect(mainColorOf(pixels, "rgba")).toBe("#00a050")
	})

	it("calls a black tile with a white glyph, as X's is, neutral: it reads on any card as it is", () => {
		const pixels = bitmap(
			...repeat(86, [0, 0, 0, 255] as const),
			...repeat(14, [255, 255, 255, 255] as const),
		)
		expect(mainColorOf(pixels, "rgba")).toBe("#808080")
	})

	it("calls a lone black glyph black, with a few light pixels at its edges", () => {
		const pixels = bitmap(
			...repeat(20, [255, 255, 255, 0] as const),
			...repeat(19, [0, 0, 0, 255] as const),
			[200, 200, 200, 255],
		)
		expect(mainColorOf(pixels, "rgba")).toBe("#000000")
	})

	it("keeps a small accent on black for what it is: a black icon", () => {
		const pixels = bitmap(...repeat(30, [10, 10, 10, 255] as const), [255, 0, 0, 255])
		expect(mainColorOf(pixels, "rgba")).toBe("#0a0a0a")
	})

	it("gives nothing for an icon with no opaque pixels", () => {
		expect(mainColorOf(bitmap([0, 0, 0, 0]), "rgba")).toBeNull()
	})
})

/** An `.ico` holding one image, `size` pixels square. */
const ico = (size: number, image: Uint8Array) => {
	const bytes = new Uint8Array(6 + 16 + image.length)
	const view = new DataView(bytes.buffer)
	view.setUint16(2, 1, true)
	view.setUint16(4, 1, true)
	bytes[6] = size
	bytes[7] = size
	view.setUint32(6 + 8, image.length, true)
	view.setUint32(6 + 12, 22, true)
	bytes.set(image, 22)
	return bytes
}

describe("largestIcoImage", () => {
	it("hands over an embedded PNG to decode", () => {
		const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
		expect(largestIcoImage(ico(32, png))).toEqual({ _tag: "Png", bytes: png })
	})

	it("reads a 32-bit bitmap's pixels as RGBA", () => {
		const header = new Uint8Array(40)
		const view = new DataView(header.buffer)
		view.setUint32(0, 40, true)
		view.setInt32(4, 1, true)
		view.setInt32(8, 2, true)
		view.setUint16(14, 32, true)
		const image = Uint8Array.from([...header, 240, 155, 29, 255])
		expect(largestIcoImage(ico(1, image))).toEqual({
			_tag: "Pixels",
			rgba: Uint8Array.from([29, 155, 240, 255]),
		})
	})

	it("turns down bytes that are not an icon", () => {
		expect(largestIcoImage(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]))).toBeNull()
	})
})

describe("svgColorOf", () => {
	it("picks the vivid colour named most", () => {
		const svg = `<svg><path fill="#24292F"/><path fill="#ff4500"/><circle fill="#FF4500"/></svg>`
		expect(svgColorOf(svg)).toBe("#ff4500")
	})

	it("reads three-digit colours", () => {
		expect(svgColorOf(`<svg><rect fill="#f00"/></svg>`)).toBe("#ff0000")
	})

	it("falls back to black or white for a monochrome icon", () => {
		expect(svgColorOf(`<svg><path fill="#000"/></svg>`)).toBe("#000000")
		expect(svgColorOf(`<svg><path fill="white"/></svg>`)).toBe("#ffffff")
		expect(svgColorOf(`<svg><path style="fill: black"/></svg>`)).toBe("#000000")
	})

	it("marks a monochrome icon that already adapts to dark mode as neutral", () => {
		expect(
			svgColorOf(
				`<svg><style>path{fill:#181717}@media(prefers-color-scheme:dark){path{fill:#ffffff}}</style><path/></svg>`,
			),
		).toBe("#808080")
	})

	it("gives nothing for an icon that names no colour", () => {
		expect(svgColorOf(`<svg><path fill="currentColor"/></svg>`)).toBeNull()
	})
})
