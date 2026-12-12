import type { Html } from "@effect/ui/html"
import { resolveStyle, type Color, type Style } from "./style.ts"

const pixels = (value: number | undefined) => (value === undefined ? undefined : `${value}px`)
const paint = (role: Color | undefined) =>
	role === undefined ? undefined : `var(--${role === "muted" ? "text-muted" : role})`

export const htmlStyle = (style: Style): Html.Style => {
	const { font, foreground, background, layout, gap, padding, radius, width, height, expand } =
		resolveStyle(style)
	return {
		fontSize: pixels(font?.size),
		fontWeight: font?.weight.toString(),
		letterSpacing: pixels(font?.tracking),
		color: paint(foreground),
		backgroundColor: paint(background),
		display: layout && "flex",
		flexDirection: layout,
		alignItems: layout === "row" ? "center" : undefined,
		gap: pixels(gap),
		padding: pixels(padding),
		borderRadius: pixels(radius),
		width: pixels(width),
		height: pixels(height),
		flex: expand === undefined ? undefined : expand ? "1" : "none",
	}
}

/** Retain the concrete builder, including its event types and available children. */
export const styled = <Element>(element: { style: (style: Html.Style) => Element }, style: Style): Element =>
	element.style(htmlStyle(style))
