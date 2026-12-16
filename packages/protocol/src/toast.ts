/**
 * A toast, after Arc's: a small pill that rises at the bottom of the page for a moment to say what a
 * shortcut did where nothing else on screen would, such as ⇧⌘C copying the page's URL. The shell says
 * which one it is and the UI words it. `Zoomed` is Arc's zoom readout instead: the page's new zoom, in the
 * tab's top right corner, for each ⌘+ and ⌘- pressed.
 */
import { Schema } from "effect"

export const ToastKind = Schema.Literals([
	"OpeningChromium",
	"OpeningWebKit",
	"CopiedUrl",
	"CopiedMarkdownUrl",
	"CopiedScreenshot",
	"ClearedCache",
	"SentFeedback",
	"Zoomed",
	/** A part of the window the host draws stopped working, and could not be brought back. */
	"WindowFailed",
])
export type ToastKind = typeof ToastKind.Type

export const Toast = Schema.Struct({
	/** Counts up with every toast, so the same kind twice in a row shows again rather than staying. */
	id: Schema.Int,
	kind: ToastKind,
	/** The page's zoom in percent, for `Zoomed`. */
	zoom: Schema.optionalKey(Schema.Int),
})
export type Toast = typeof Toast.Type
