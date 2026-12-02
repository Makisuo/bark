/**
 * Colour arithmetic for themes: `#rrggbb` to and from RGB and HSL, and turning a backdrop into one for
 * light or dark mode, which is what Arc's Light, Dark and Auto buttons do to a theme.
 */
import { Match, Schema } from "effect"
import { type Backdrop, type Scheme, type Theme, ThemeColor, ThemeLook } from "./theme.ts"

export interface Rgb {
	readonly r: number
	readonly g: number
	readonly b: number
}

/** Hue in degrees, saturation and lightness from 0 to 1. */
export interface Hsl {
	readonly h: number
	readonly s: number
	readonly l: number
}

const decodeColor = Schema.decodeUnknownSync(ThemeColor)

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export const rgbOf = (hex: ThemeColor): Rgb => ({
	r: Number.parseInt(hex.slice(1, 3), 16),
	g: Number.parseInt(hex.slice(3, 5), 16),
	b: Number.parseInt(hex.slice(5, 7), 16),
})

export const hexOf = ({ r, g, b }: Rgb): ThemeColor =>
	decodeColor(
		`#${[r, g, b]
			.map((channel) =>
				Math.round(clamp(channel, 0, 255))
					.toString(16)
					.padStart(2, "0"),
			)
			.join("")}`,
	)

const hslOf = ({ r, g, b }: Rgb): Hsl => {
	const [red, green, blue] = [r / 255, g / 255, b / 255]
	const max = Math.max(red, green, blue)
	const min = Math.min(red, green, blue)
	const l = (max + min) / 2
	const d = max - min
	if (d === 0) return { h: 0, s: 0, l }
	const s = d / (1 - Math.abs(2 * l - 1))
	const sector =
		max === red
			? ((green - blue) / d + 6) % 6
			: max === green
				? (blue - red) / d + 2
				: (red - green) / d + 4
	return { h: sector * 60, s: clamp(s, 0, 1), l }
}

const rgbOfHsl = ({ h, s, l }: Hsl): Rgb => {
	const hue = ((h % 360) + 360) % 360
	const c = (1 - Math.abs(2 * l - 1)) * s
	const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
	const m = l - c / 2
	const [r, g, b] =
		hue < 60
			? [c, x, 0]
			: hue < 120
				? [x, c, 0]
				: hue < 180
					? [0, c, x]
					: hue < 240
						? [0, x, c]
						: hue < 300
							? [x, 0, c]
							: [c, 0, x]
	return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 }
}

export const hslOfHex = (hex: ThemeColor): Hsl => hslOf(rgbOf(hex))
export const hexOfHsl = (hsl: Hsl): ThemeColor => hexOf(rgbOfHsl(hsl))

/** Light themes keep their colours pale, dark ones deep, so text reads on them either way. */
const LIGHTNESS = { Light: [0.72, 0.93], Dark: [0.1, 0.26] } as const

/** The backdrop made for `scheme`: its colours' lightness brought into that mode's range. */
export const backdropFor = (backdrop: Backdrop, scheme: Scheme): Backdrop => {
	const [min, max] = LIGHTNESS[scheme]
	return {
		...backdrop,
		scheme,
		colors: backdrop.colors.map((color) => {
			const hsl = hslOfHex(color)
			return hsl.l >= min && hsl.l <= max ? color : hexOfHsl({ ...hsl, l: clamp(hsl.l, min, max) })
		}),
	}
}

/**
 * Arc's three buttons under a theme's colours: always light, always dark, or `Auto`, which follows the
 * system with a light and a dark version of the same colours.
 */
export const ThemeMode = Schema.Literals(["Light", "Auto", "Dark"])
export type ThemeMode = typeof ThemeMode.Type

export const modeOf = (theme: Theme): ThemeMode =>
	ThemeLook.match(theme.look, {
		Fixed: ({ backdrop }) => backdrop.scheme,
		Adaptive: () => "Auto" as const,
	})

/** The theme in `mode`, starting from the backdrop it shows now in `appearance`. */
export const withMode = (theme: Theme, current: Backdrop, mode: ThemeMode): Theme => ({
	...theme,
	look: Match.value(mode).pipe(
		Match.when("Light", () => ThemeLook.cases.Fixed.make({ backdrop: backdropFor(current, "Light") })),
		Match.when("Dark", () => ThemeLook.cases.Fixed.make({ backdrop: backdropFor(current, "Dark") })),
		Match.when("Auto", () =>
			ThemeLook.cases.Adaptive.make({
				light: backdropFor(current, "Light"),
				dark: backdropFor(current, "Dark"),
			}),
		),
		Match.exhaustive,
	),
})
