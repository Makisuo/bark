import { rgbOf, type ThemeColor } from "@bark/protocol"

/** The colour's relative luminance, as WCAG defines it, from 0 for black to 1 for white. */
export const luminanceOf = (color: ThemeColor) => {
	const { r, g, b } = rgbOf(color)
	const linear = (channel: number) => {
		const c = channel / 255
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
	}
	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}
