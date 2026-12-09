/**
 * An extension's side panel (`chrome.sidePanel`): its page, docked at the right of the page's place, the
 * width of `SIDE_PANEL_WIDTH`, under a header with its name and a button that closes it. The shell lays the
 * panel's own view under the header and narrows the tabs on screen to leave it room; the UI draws the
 * header and the card round it in the same place.
 */
import { Schema } from "effect"
import { Rect } from "./site.ts"

/**
 * The side panel the profile on screen shows. `frame` is its card in the window, header and page
 * together: the shell lays the panel's own view over the card below its header.
 */
export const SidePanel = Schema.Struct({
	extension: Schema.String,
	/** The extension's name, which the header shows. */
	name: Schema.String,
	/** The extension's icon (a data URL), or empty when it has none. */
	icon: Schema.String,
	frame: Rect,
})
export type SidePanel = typeof SidePanel.Type

/** How wide the side panel is, header and page, in CSS pixels; Chrome's is 320 at its narrowest. */
export const SIDE_PANEL_WIDTH = 360

/** How tall the side panel's header is, above its page: the shell and the UI both place the page under it. */
export const SIDE_PANEL_HEADER_HEIGHT = 36
