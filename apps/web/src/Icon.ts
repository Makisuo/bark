/**
 * The page's glyphs and the Bark mark, drawn as the browser's UI draws them: a span that `styles.css`
 * paints with a CSS mask in the current colour. They decorate text that says the same, so they are hidden
 * from assistive technology.
 */
import type { Html } from "@effect/ui/html"

export type Glyph =
	| "agent"
	| "check"
	| "duplicate"
	| "import"
	| "pin"
	| "folder"
	| "split"
	| "expand"
	| "switch"
	| "brush"
	| "zap"
	| "search"
	| "moon"
	| "apple"
	| "windows"
	| "linux"
	| "github"

export const Icon = <M>(h: Html.H<M>, glyph: Glyph) =>
	h.span.class("icon", `icon-${glyph}`).attr("aria-hidden", "true")

export const Mark = <M>(h: Html.H<M>) => h.span.class("mark").attr("aria-hidden", "true")
