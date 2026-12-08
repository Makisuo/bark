/**
 * A favicon's main colour, which a Favorite's ring is drawn in. Pure: `browser.ts` fetches the icon and
 * hands over its decoded pixels, or its bytes when Electron cannot decode them (an `.ico`, an SVG).
 */
import { hexOf, type ThemeColor } from "@bark/protocol"

/** The order a bitmap's four bytes per pixel come in: Electron's `toBitmap` gives the platform's, BGRA. */
export type PixelOrder = "rgba" | "bgra"

/** Hue buckets the chromatic pixels fall into; the fullest one is the icon's colour. */
const HUES = 24

/** Below this share of the opaque pixels, an icon's colour is an accent on black or white, not its own. */
const MIN_CHROMATIC_SHARE = 0.08

/**
 * From this share of a black-and-white icon's opaque pixels, its lesser half is a glyph on a tile of the
 * other (X's white X on black), not stray edge pixels: the icon carries its own contrast.
 */
const MIN_TWO_TONE_SHARE = 0.1

/** The colour of an icon that reads on any card as it is, neither light nor dark (`iconTone` in the UI). */
const NEUTRAL = hexOf({ r: 128, g: 128, b: 128 })

interface Pixel {
	readonly r: number
	readonly g: number
	readonly b: number
}

const saturationAndLightness = ({ r, g, b }: Pixel) => {
	const max = Math.max(r, g, b) / 255
	const min = Math.min(r, g, b) / 255
	const l = (max + min) / 2
	const d = max - min
	return { s: d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1)), l }
}

const hueOf = ({ r, g, b }: Pixel) => {
	const max = Math.max(r, g, b)
	const d = max - Math.min(r, g, b)
	if (d === 0) return 0
	const sector = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
	return sector * 60
}

const average = (pixels: ReadonlyArray<Pixel>): ThemeColor => {
	const sum = pixels.reduce((acc, p) => ({ r: acc.r + p.r, g: acc.g + p.g, b: acc.b + p.b }), {
		r: 0,
		g: 0,
		b: 0,
	})
	return hexOf({ r: sum.r / pixels.length, g: sum.g / pixels.length, b: sum.b / pixels.length })
}

/**
 * The colour an icon reads as: the fullest hue among its vivid pixels, or, for an icon that is all black,
 * white and grey, whichever of its dark and light halves covers more of it. A black-and-white tile with a
 * glyph of the other tone (X's, Notion's) reads as neutral grey instead, so the UI does not invert it as
 * it does a lone black or white glyph that would vanish on a card of its own tone. `null` for an icon with
 * no opaque pixels.
 */
export const mainColorOf = (bitmap: Uint8Array, order: PixelOrder): ThemeColor | null => {
	const opaque: Array<Pixel> = []
	for (let at = 0; at + 3 < bitmap.length; at += 4) {
		if ((bitmap[at + 3] ?? 0) < 128) continue
		const first = bitmap[at] ?? 0
		const third = bitmap[at + 2] ?? 0
		opaque.push({
			r: order === "rgba" ? first : third,
			g: bitmap[at + 1] ?? 0,
			b: order === "rgba" ? third : first,
		})
	}
	if (opaque.length === 0) return null

	const buckets = Array.from({ length: HUES }, (): Array<Pixel> => [])
	const weights = Array.from({ length: HUES }, () => 0)
	let chromatic = 0
	for (const pixel of opaque) {
		const { s, l } = saturationAndLightness(pixel)
		if (s < 0.25 || l < 0.12 || l > 0.92) continue
		const bucket = Math.floor(hueOf(pixel) / (360 / HUES)) % HUES
		buckets[bucket]?.push(pixel)
		// A vivid pixel says more about the brand than a muted one.
		weights[bucket] = (weights[bucket] ?? 0) + s
		chromatic += 1
	}
	if (chromatic / opaque.length >= MIN_CHROMATIC_SHARE) {
		const fullest = weights.indexOf(Math.max(...weights))
		return average(buckets[fullest] ?? [])
	}
	const dark = opaque.filter((pixel) => saturationAndLightness(pixel).l < 0.5)
	const light = opaque.filter((pixel) => saturationAndLightness(pixel).l >= 0.5)
	if (Math.min(dark.length, light.length) / opaque.length >= MIN_TWO_TONE_SHARE) return NEUTRAL
	return average(dark.length >= light.length ? dark : light)
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47]

/** An image inside an `.ico`: a PNG to decode, or the RGBA pixels of a 32-bit bitmap. */
export type IcoImage =
	| { readonly _tag: "Png"; readonly bytes: Uint8Array }
	| { readonly _tag: "Pixels"; readonly rgba: Uint8Array }

/**
 * The largest image in an `.ico`, or `null` for bytes that are not one, or whose largest image is a
 * bitmap of fewer than 32 bits, which no site's icon has needed for years.
 */
export const largestIcoImage = (bytes: Uint8Array): IcoImage | null => {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	if (bytes.length < 6 || view.getUint16(0, true) !== 0 || view.getUint16(2, true) !== 1) return null
	const count = view.getUint16(4, true)
	let best: { size: number; length: number; offset: number } | null = null
	for (let index = 0; index < count; index++) {
		const entry = 6 + index * 16
		if (entry + 16 > bytes.length) return null
		// A width or height of 0 means 256.
		const size = bytes[entry] === 0 ? 256 : (bytes[entry] ?? 0)
		const length = view.getUint32(entry + 8, true)
		const offset = view.getUint32(entry + 12, true)
		if (offset + length > bytes.length) continue
		if (best === null || size > best.size) best = { size, length, offset }
	}
	if (best === null) return null
	const image = bytes.subarray(best.offset, best.offset + best.length)
	if (PNG_SIGNATURE.every((byte, at) => image[at] === byte)) return { _tag: "Png", bytes: image }

	// A BITMAPINFOHEADER, then the pixels bottom row first; its height counts the AND mask's rows too.
	const header = new DataView(image.buffer, image.byteOffset, image.byteLength)
	if (image.length < 40) return null
	const headerSize = header.getUint32(0, true)
	const width = header.getInt32(4, true)
	const height = header.getInt32(8, true) / 2
	if (header.getUint16(14, true) !== 32 || width <= 0 || height <= 0) return null
	const pixels = image.subarray(headerSize, headerSize + width * height * 4)
	if (pixels.length < width * height * 4) return null
	const rgba = new Uint8Array(width * height * 4)
	for (let at = 0; at < width * height * 4; at += 4) {
		rgba[at] = pixels[at + 2] ?? 0
		rgba[at + 1] = pixels[at + 1] ?? 0
		rgba[at + 2] = pixels[at] ?? 0
		rgba[at + 3] = pixels[at + 3] ?? 0
	}
	return { _tag: "Pixels", rgba }
}

const HEX_COLOR = /#([0-9a-f]{6}|[0-9a-f]{3})\b/gi
const NAMED_PAINT = /\b(?:fill|stroke|stop-color)\s*(?:=\s*["']?|:\s*)(white|black)\b/gi
const ADAPTIVE_SVG = /prefers-color-scheme\s*:/i

/**
 * An SVG icon's colour, from the colours its markup names: the one named most among the vivid ones, or
 * among them all when none is (including named `white` and `black` paints, as GitHub's dark favicon
 * uses). A monochrome SVG that already switches with `prefers-color-scheme` reads as neutral grey, so
 * its ring stays monochrome without the UI inverting it again.
 */
export const svgColorOf = (svg: string): ThemeColor | null => {
	const hexes = [...svg.matchAll(HEX_COLOR)].map(([, digits = ""]) =>
		hexOf(
			digits.length === 3
				? {
						r: Number.parseInt(`${digits[0]}${digits[0]}`, 16),
						g: Number.parseInt(`${digits[1]}${digits[1]}`, 16),
						b: Number.parseInt(`${digits[2]}${digits[2]}`, 16),
					}
				: {
						r: Number.parseInt(digits.slice(0, 2), 16),
						g: Number.parseInt(digits.slice(2, 4), 16),
						b: Number.parseInt(digits.slice(4, 6), 16),
					},
		),
	)
	const paints = [...svg.matchAll(NAMED_PAINT)].map(([, word = ""]) =>
		word.toLowerCase() === "white" ? hexOf({ r: 255, g: 255, b: 255 }) : hexOf({ r: 0, g: 0, b: 0 }),
	)
	const named = [...hexes, ...paints]
	const vivid = named.filter((hex) => {
		const { s, l } = saturationAndLightness({
			r: Number.parseInt(hex.slice(1, 3), 16),
			g: Number.parseInt(hex.slice(3, 5), 16),
			b: Number.parseInt(hex.slice(5, 7), 16),
		})
		return s >= 0.25 && l >= 0.12 && l <= 0.92
	})
	if (vivid.length === 0 && named.length > 0 && ADAPTIVE_SVG.test(svg)) return NEUTRAL
	const pool = vivid.length > 0 ? vivid : named
	const counts = new Map<ThemeColor, number>()
	for (const hex of pool) counts.set(hex, (counts.get(hex) ?? 0) + 1)
	let best: ThemeColor | null = null
	for (const [hex, count] of counts) if (best === null || count > (counts.get(best) ?? 0)) best = hex
	return best
}
