/**
 * The sidebar's glyphs and the Bark mark. Effect UI's HTML vocabulary has no SVG elements, so each is a
 * span that `styles.css` paints with a CSS mask in `currentColor` (`.icon-<glyph>`, `.mark`).
 */
import type { Html } from "@effect/ui/html"

export type Glyph = "sidebar" | "back" | "forward" | "reload" | "plus" | "close" | "clear"

export const Icon = <M>(h: Html.H<M>, glyph: Glyph) =>
	h.span.class("icon", `icon-${glyph}`).attr("aria-hidden", "true")

export const Mark = <M>(h: Html.H<M>) => h.span.class("mark").attr("aria-hidden", "true")
