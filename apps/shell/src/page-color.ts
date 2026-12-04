/**
 * The colour along a page's top edge, which the top bar over it is drawn in so the two read as one, as
 * Safari's and Dia's do. Pure: `browser.ts` captures the strip (`View.captureTop`) and hands over its pixels.
 */
import { hexOf, type ThemeColor } from "@bark/protocol"
import type { PixelOrder } from "./favicon-color.ts"

/** How tall a strip is captured, in points: thin enough to miss the page's content under its edge. */
export const PAGE_EDGE_HEIGHT = 2

/**
 * Below this share of the strip, the commonest colour is one of several (a gradient, a row of logos)
 * rather than the edge's own, and the bar keeps the theme's colour instead.
 */
const MIN_SHARE = 0.5

/** Channel values are bucketed by their top 4 bits, so anti-aliasing and dithering count as one colour. */
const bucketOf = (r: number, g: number, b: number) => ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)

/**
 * The colour most of the strip is, averaged over the pixels of that colour, or `null` when no colour covers
 * at least half of its opaque pixels, or it has none.
 */
export const edgeColorOf = (bitmap: Uint8Array, order: PixelOrder): ThemeColor | null => {
	const sums = new Map<number, { r: number; g: number; b: number; count: number }>()
	let opaque = 0
	for (let at = 0; at + 3 < bitmap.length; at += 4) {
		if ((bitmap[at + 3] ?? 0) < 128) continue
		const first = bitmap[at] ?? 0
		const third = bitmap[at + 2] ?? 0
		const r = order === "rgba" ? first : third
		const g = bitmap[at + 1] ?? 0
		const b = order === "rgba" ? third : first
		const key = bucketOf(r, g, b)
		const sum = sums.get(key) ?? { r: 0, g: 0, b: 0, count: 0 }
		sum.r += r
		sum.g += g
		sum.b += b
		sum.count += 1
		sums.set(key, sum)
		opaque += 1
	}
	let best: { r: number; g: number; b: number; count: number } | undefined
	for (const sum of sums.values()) if (best === undefined || sum.count > best.count) best = sum
	if (best === undefined || best.count < opaque * MIN_SHARE) return null
	return hexOf({ r: best.r / best.count, g: best.g / best.count, b: best.b / best.count })
}
