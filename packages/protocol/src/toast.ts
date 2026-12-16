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
	/** The links of the tabs picked in the sidebar, one per line (their menu's Copy Links). */
	"CopiedLinks",
	"CopiedScreenshot",
	"ClearedCache",
	"SentFeedback",
	/** Pause All Media: how many tabs it paused (`count`), none when nothing played. */
	"PausedMedia",
	"Zoomed",
	/** The first time a drag of its edge hid the sidebar: Toggle Sidebar's keys (`keys`) show and hide it. */
	"HidSidebar",
	/** A part of the window the host draws stopped working, and could not be brought back. */
	"WindowFailed",
	/**
	 * The page kept a Use Both shortcut's press: "Press ⌘W again to Close Tab", with `keys` and the action's
	 * `title`. The next press is Bark's while it shows.
	 */
	"PressAgain",
	/**
	 * Air Traffic Control sent a tab to a profile not on screen (`title`, its name), as a redirect did on its
	 * way: "New Tab Created in Work", as Arc says it.
	 */
	"RoutedTab",
])
export type ToastKind = typeof ToastKind.Type

export const Toast = Schema.Struct({
	/** Counts up with every toast, so the same kind twice in a row shows again rather than staying. */
	id: Schema.Int,
	kind: ToastKind,
	/** The page's zoom in percent, for `Zoomed`. */
	zoom: Schema.optionalKey(Schema.Int),
	/** The shortcut's keys and its action's name, for `PressAgain`; Toggle Sidebar's keys, if bound, for `HidSidebar`. */
	keys: Schema.optionalKey(Schema.String),
	title: Schema.optionalKey(Schema.String),
	/** The tabs Pause All Media paused, for `PausedMedia`. */
	count: Schema.optionalKey(Schema.Int),
})
export type Toast = typeof Toast.Type
