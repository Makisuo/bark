/**
 * Clicking an extension's toolbar button from the shell, using the same action as the UI: its
 * popup opens at the top right of the tab, or the extension hears `action.onClicked`. The app menu's
 * Extensions items and agents' `extension_popup` click it this way.
 */
import { CONTENT_INSET } from "@bark/protocol"
import type { Browser } from "./browser.ts"

/** The point the popup hangs from: a button's size, at the top right of the tab. */
const ANCHOR_SIZE = 32

export const clickExtensionButton = (
	browser: Pick<Browser["Service"], "window" | "activateExtension">,
	id: string,
) => {
	const { width } = browser.window.contentSize()
	return browser.activateExtension({
		id,
		menu: false,
		alignment: "bottom left",
		anchor: {
			x: width - CONTENT_INSET - ANCHOR_SIZE,
			y: CONTENT_INSET,
			width: ANCHOR_SIZE,
			height: ANCHOR_SIZE,
		},
	})
}
