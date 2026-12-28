import { Schema } from "effect"

// Logical units. Keep theme roles symbolic until a host paints them.
const Color = Schema.Literals([
	"text",
	"muted",
	"accent",
	"key",
	"field",
	"card",
	"line",
	"palette",
	"hover",
	"pressed",
])
export type Color = typeof Color.Type
const Font = Schema.Literals(["display", "metric", "heading", "body", "label", "caption", "small"])
const fonts = {
	display: { size: 32, weight: 550, tracking: -1 },
	metric: { size: 24, weight: 550, tracking: -1 },
	heading: { size: 13, weight: 600, tracking: -0.13 },
	body: { size: 13, weight: 400, tracking: 0 },
	label: { size: 12, weight: 600, tracking: 0 },
	caption: { size: 12, weight: 400, tracking: 0 },
	small: { size: 11, weight: 400, tracking: 0 },
} satisfies Record<typeof Font.Type, { size: number; weight: number; tracking: number }>
const Scale = Schema.Literals(["xs", "sm", "md", "lg", "xl"])
const spaces = { xs: 4, sm: 6, md: 8, lg: 12, xl: 16 } satisfies Record<typeof Scale.Type, number>
const Length = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
const Space = Schema.Union([Scale, Length])

/** A style is data. No renderer-specific units, theme values or callbacks cross the boundary. */
export const Style = Schema.Struct({
	font: Schema.optionalKey(Font),
	foreground: Schema.optionalKey(Color),
	background: Schema.optionalKey(Color),
	layout: Schema.optionalKey(Schema.Literals(["row", "column"])),
	gap: Schema.optionalKey(Space),
	padding: Schema.optionalKey(Space),
	radius: Schema.optionalKey(Space),
	width: Schema.optionalKey(Length),
	height: Schema.optionalKey(Length),
	expand: Schema.optionalKey(Schema.Boolean),
})
export type Style = typeof Style.Type

const units = (space: typeof Space.Type | undefined) => (typeof space === "string" ? spaces[space] : space)
const decode = Schema.decodeUnknownSync(Style, { onExcessProperty: "error" })

/** Resolve named typography and spacing. */
export const resolveStyle = (style: Style) => {
	const { font, gap, padding, radius, ...rest } = decode(style)
	return {
		...rest,
		font: font === undefined ? undefined : fonts[font],
		gap: units(gap),
		padding: units(padding),
		radius: units(radius),
	}
}

/** Puts a style on an element of a widget. Bark resolves it where it draws the element. */
export const styled = <Element extends { readonly attr: (name: string, value: string) => object }>(
	element: Element,
	style: Style,
	// SAFETY: a builder's `attr` returns the builder it was called on, with its events and children types.
): Element => element.attr("bark-style", JSON.stringify(style)) as Element
