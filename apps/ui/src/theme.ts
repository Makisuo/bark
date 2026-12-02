/**
 * Turns a theme's backdrop into what `styles.css` paints with: the window's fill and grain, the
 * appearance the sidebar draws in, and text, accent and panel colours tinted with the theme's hue.
 * The rest of the sidebar's tokens are white and black veils over the fill, so they suit any colour.
 * Also where a colour sits on the theme editor's colour pad, and the colour at a point of it.
 */
import {
	type Backdrop,
	backdropOf,
	type BrowserState,
	DEFAULT_THEME,
	type Hsl,
	hexOf,
	hexOfHsl,
	hslOfHex,
	rgbOf,
	type Theme,
	type ThemeColor,
} from "@bark/protocol"

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const css = ({ h, s, l }: Hsl, alpha = 1) =>
	`hsl(${h.toFixed(1)} ${(s * 100).toFixed(1)}% ${(l * 100).toFixed(1)}%${alpha < 1 ? ` / ${alpha.toFixed(3)}` : ""})`

/** The colours' average, as one solid colour: what sits behind text drawn over the fill. */
export const averageColor = (colors: ReadonlyArray<ThemeColor>): ThemeColor => {
	const rgbs = colors.map(rgbOf)
	const mean = (pick: (rgb: (typeof rgbs)[number]) => number) =>
		rgbs.reduce((sum, rgb) => sum + pick(rgb), 0) / Math.max(1, rgbs.length)
	return hexOf({ r: mean((c) => c.r), g: mean((c) => c.g), b: mean((c) => c.b) })
}

/** A colour to add next to `color` in the theme editor: the same, a step round the wheel. */
export const nextColor = (color: ThemeColor): ThemeColor => {
	const hsl = hslOfHex(color)
	return hexOfHsl({ ...hsl, h: (hsl.h + 40) % 360, s: Math.max(hsl.s, 0.4) })
}

/** The fill's opacity over the window's glass: a theme at full intensity hides the desktop entirely. */
const fillOpacity = (intensity: number) => 0.45 + 0.55 * intensity

const withAlpha = (hex: ThemeColor, alpha: number) => {
	const { r, g, b } = rgbOf(hex)
	return alpha >= 1 ? hex : `rgb(${r} ${g} ${b} / ${(alpha * 100).toFixed(1)}%)`
}

/**
 * The window's fill: one colour is flat, two run top to bottom, and three blend from the corners into
 * the middle one, as Arc's gradients do.
 */
export const backdropFill = ({ colors, intensity }: Backdrop): string => {
	const alpha = fillOpacity(intensity)
	const [first, second, third] = colors.map((color) => withAlpha(color, alpha))
	if (second === undefined) return `linear-gradient(${first}, ${first})`
	if (third === undefined) return `linear-gradient(170deg, ${first}, ${second})`
	return [
		`radial-gradient(120% 75% at 0% 0%, ${first}, transparent 78%)`,
		`radial-gradient(120% 75% at 100% 100%, ${third}, transparent 78%)`,
		`linear-gradient(${second}, ${second})`,
	].join(", ")
}

/** The most colourful of the colours, which the accent is made from. */
const liveliest = (colors: ReadonlyArray<ThemeColor>): Hsl =>
	colors
		.map(hslOfHex)
		.reduce((best, hsl) =>
			hsl.s * (1 - Math.abs(2 * hsl.l - 1)) > best.s * (1 - Math.abs(2 * best.l - 1)) ? hsl : best,
		)

/**
 * How strongly the grain shows. Arc's grain is a fine film over the colour that is plain to see at
 * full strength without hiding the colour.
 */
export const grainOpacity = (grain: number) => grain * 0.55

/** The CSS custom properties, and `color-scheme`, a backdrop sets on the page. */
export const themeStyle = (backdrop: Backdrop): Record<string, string> => {
	const base = hslOfHex(averageColor(backdrop.colors))
	const lively = liveliest(backdrop.colors)
	const light = backdrop.scheme === "Light"
	const tint = Math.min(base.s, 0.35)
	const text: Hsl = light ? { h: base.h, s: tint, l: 0.12 } : { h: base.h, s: Math.min(tint, 0.3), l: 0.95 }
	// Grey themes keep a neutral accent; coloured ones take their liveliest colour, made readable.
	const accent: Hsl =
		lively.s < 0.08
			? { h: base.h, s: lively.s, l: light ? 0.3 : 0.8 }
			: {
					h: lively.h,
					s: Math.max(lively.s, 0.5),
					l: light ? clamp(lively.l, 0.36, 0.5) : clamp(lively.l, 0.62, 0.74),
				}
	return {
		colorScheme: light ? "light" : "dark",
		"--backdrop": backdropFill(backdrop),
		"--backdrop-solid": averageColor(backdrop.colors),
		"--grain": grainOpacity(backdrop.grain).toFixed(3),
		"--text": css(text),
		"--text-muted": css(text, 0.55),
		"--accent": css(accent),
		"--palette": light
			? css({ h: base.h, s: tint * 0.6, l: 0.985 })
			: css({ h: base.h, s: tint * 0.6, l: 0.16 }),
	}
}

/** The theme the window shows, and the backdrop it shows in the system's current appearance. */
export const shownTheme = (browser: BrowserState | null): { theme: Theme; backdrop: Backdrop } => {
	const theme = browser?.themes.find((each) => each.id === browser.themeId) ?? DEFAULT_THEME
	return { theme, backdrop: backdropOf(theme, browser?.appearance ?? "Light") }
}

/** A point on the colour pad, each axis from 0 at the left or top to 1. */
export interface PadPoint {
	readonly x: number
	readonly y: number
}

/**
 * Where a colour sits on the colour pad, as on Arc's: the hue goes round the centre, starting with red
 * at the top, and the saturation runs from grey in the centre to full at the edge.
 */
export const padPointOf = (color: ThemeColor): PadPoint => {
	const { h, s } = hslOfHex(color)
	const angle = ((h - 90) * Math.PI) / 180
	return { x: 0.5 + Math.cos(angle) * s * 0.5, y: 0.5 + Math.sin(angle) * s * 0.5 }
}

/** The colour at a point of the pad, keeping the lightness the colour had, so a dark theme stays dark. */
export const colorAtPad = ({ x, y }: PadPoint, lightness: number): ThemeColor => {
	const dx = x - 0.5
	const dy = y - 0.5
	const s = clamp(Math.hypot(dx, dy) * 2, 0, 1)
	const h = ((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360
	return hexOfHsl({ h, s, l: lightness })
}

/** The handle nearest `point`, which a press on the pad moves. */
export const nearestHandle = (colors: ReadonlyArray<ThemeColor>, point: PadPoint): number =>
	colors
		.map((color, index) => {
			const at = padPointOf(color)
			return { index, distance: Math.hypot(at.x - point.x, at.y - point.y) }
		})
		.reduce((best, each) => (each.distance < best.distance ? each : best), {
			index: 0,
			distance: Infinity,
		}).index
