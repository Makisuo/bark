/**
 * What the overlay's view shows: the shell lays this page over the window, transparent, while
 * `BrowserState.overlay` is set (`apps/shell/src/browser.ts`): the palette, the site controls, the theme
 * editor or a profile's icon picker. Each draws itself only while it
 * is the one that is open, so the page under them shows through everywhere else.
 */
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { Palette } from "./Palette.ts"
import { ProfileIconPicker } from "./ProfileIconPicker.ts"
import { SiteControls } from "./SiteControls.ts"
import { ThemeEditor } from "./ThemeEditor.ts"

export const Overlay = Html.component({
	name: "Overlay",
	model: Schema.Struct({}),
	message: Schema.Never,
}).make({
	init: () => ({}),
	update: ($) => $.model,
	view: (h) =>
		h.div
			.class("overlay")
			.children(Palette(h, {}), SiteControls(h, {}), ThemeEditor(h, {}), ProfileIconPicker(h, {})),
})
