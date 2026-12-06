/**
 * The colours of a shot, read from a small sample of its pixels: whether it is light or dark, what colour
 * its top edge is (a window's bar takes it, so the frame and the page read as one), and its accent, the
 * strongest colour in it, which the `auto` background and the `glow` shadow are made from.
 *
 * Hue and strength are measured in OKLCH, where equal steps look equal: a mesh built by turning the
 * accent's hue keeps the same weight all the way round.
 */

export interface Rgb {
	readonly r: number
	readonly g: number
	readonly b: number
}

interface Accent {
	/** Degrees, 0 to 360. */
	readonly hue: number
	readonly chroma: number
}

export interface Palette {
	/** Whether the shot is dark on the whole. */
	readonly dark: boolean
	readonly average: Rgb
	/** The colour of the shot's top edge, and whether that edge is one colour all along. */
	readonly top: Rgb
	readonly topUniform: boolean
	/** The strongest colour, or `null` for a shot in greys. */
	readonly accent: Accent | null
}

const linear = (channel: number) => {
	const unit = channel / 255
	return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4
}

/** Relative luminance, 0 for black to 1 for white. */
export const luminance = ({ r, g, b }: Rgb) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)

/** Lightness (0 to 1), chroma (0 to about 0.37) and hue (degrees) in OKLCH. */
export const toOklch = ({ r, g, b }: Rgb) => {
	const [lr, lg, lb] = [linear(r), linear(g), linear(b)]
	const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
	const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
	const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
	const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
	const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
	return {
		l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		c: Math.hypot(a, bb),
		h: ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360,
	}
}

const round = (value: number, places: number) => Number(value.toFixed(places))

/** A CSS colour from OKLCH, the hue wrapped into 0 to 360. */
export const oklch = (l: number, c: number, h: number, alpha = 1) =>
	`oklch(${round(l, 3)} ${round(c, 3)} ${round(((h % 360) + 360) % 360, 1)}${alpha === 1 ? "" : ` / ${round(alpha, 3)}`})`

export const rgb = ({ r, g, b }: Rgb, alpha = 1) =>
	alpha === 1
		? `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`
		: `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)} / ${round(alpha, 3)})`

/** How many slices the hue circle is cut into to find the accent. */
const HUE_BINS = 24
/** A pixel counts toward the accent when it is this strong, and neither near black nor near white. */
const ACCENT_MIN_CHROMA = 0.07
const ACCENT_MIN_LIGHTNESS = 0.3
const ACCENT_MAX_LIGHTNESS = 0.93
/** The share of the shot's pixels that must be coloured for it to have an accent at all. */
const ACCENT_MIN_SHARE = 0.004
/** How far apart the top edge's pixels may be, per channel, and still be one colour. */
const UNIFORM_SPREAD = 14

export interface Sample {
	/** `side` by `side` pixels of the whole shot, four bytes each (red, green, blue, alpha), row by row. */
	readonly pixels: Uint8Array
	/** One row of `side` pixels: the shot's top edge. */
	readonly edge: Uint8Array
	readonly side: number
}

/** The palette of a shot. Clear pixels count for nothing, so a cut-out element is read by what is drawn of it. */
export const paletteOf = ({ pixels, edge, side }: Sample): Palette => {
	const sum = { r: 0, g: 0, b: 0, weight: 0 }
	const top = { r: 0, g: 0, b: 0, weight: 0, low: [255, 255, 255], high: [0, 0, 0] }
	const bins = Array.from({ length: HUE_BINS }, () => ({ weight: 0, x: 0, y: 0, chroma: 0, count: 0 }))
	let drawn = 0
	let coloured = 0
	for (let index = 0; index < side; index++) {
		const at = index * 4
		if ((edge[at + 3] ?? 0) < 128) continue
		const pixel = [edge[at] ?? 0, edge[at + 1] ?? 0, edge[at + 2] ?? 0] as const
		top.r += pixel[0]
		top.g += pixel[1]
		top.b += pixel[2]
		top.weight++
		for (const [channel, value] of pixel.entries()) {
			top.low[channel] = Math.min(top.low[channel] ?? 255, value)
			top.high[channel] = Math.max(top.high[channel] ?? 0, value)
		}
	}
	for (let index = 0; index < side * side; index++) {
		const at = index * 4
		if ((pixels[at + 3] ?? 0) < 128) continue
		const pixel = { r: pixels[at] ?? 0, g: pixels[at + 1] ?? 0, b: pixels[at + 2] ?? 0 }
		drawn++
		sum.r += pixel.r
		sum.g += pixel.g
		sum.b += pixel.b
		sum.weight++
		const { l, c, h } = toOklch(pixel)
		if (c < ACCENT_MIN_CHROMA || l < ACCENT_MIN_LIGHTNESS || l > ACCENT_MAX_LIGHTNESS) continue
		coloured++
		const bin = bins[Math.floor((h / 360) * HUE_BINS) % HUE_BINS]
		if (bin === undefined) continue
		const angle = (h * Math.PI) / 180
		bin.weight += c
		bin.x += Math.cos(angle) * c
		bin.y += Math.sin(angle) * c
		bin.chroma += c
		bin.count++
	}
	const mean = (total: number, weight: number, fallback: number) =>
		weight === 0 ? fallback : total / weight
	const average = {
		r: mean(sum.r, sum.weight, 255),
		g: mean(sum.g, sum.weight, 255),
		b: mean(sum.b, sum.weight, 255),
	}
	// The strongest slice with its two neighbours: a colour that straddles a boundary is not split in two.
	let best = -1
	let bestWeight = 0
	for (let index = 0; index < HUE_BINS; index++) {
		const weight =
			(bins[index]?.weight ?? 0) +
			((bins[(index + 1) % HUE_BINS]?.weight ?? 0) +
				(bins[(index + HUE_BINS - 1) % HUE_BINS]?.weight ?? 0)) /
				2
		if (weight > bestWeight) {
			best = index
			bestWeight = weight
		}
	}
	let accent: Accent | null = null
	if (best !== -1 && drawn > 0 && coloured / drawn >= ACCENT_MIN_SHARE) {
		const near = [-1, 0, 1].flatMap((step) => bins[(best + step + HUE_BINS) % HUE_BINS] ?? [])
		const x = near.reduce((total, bin) => total + bin.x, 0)
		const y = near.reduce((total, bin) => total + bin.y, 0)
		const count = near.reduce((total, bin) => total + bin.count, 0)
		const chroma = near.reduce((total, bin) => total + bin.chroma, 0)
		accent = {
			hue: ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360,
			chroma: count === 0 ? 0 : chroma / count,
		}
	}
	return {
		dark: luminance(average) < 0.2,
		average,
		top: {
			r: mean(top.r, top.weight, average.r),
			g: mean(top.g, top.weight, average.g),
			b: mean(top.b, top.weight, average.b),
		},
		topUniform:
			top.weight > 0 &&
			top.high.every((high, channel) => high - (top.low[channel] ?? 0) <= UNIFORM_SPREAD),
		accent,
	}
}
