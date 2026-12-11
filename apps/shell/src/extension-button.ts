/**
 * Clicking an extension's toolbar button from the shell, as `<browser-action-list>` does in the UI: its
 * popup opens at the top right of the tab, or the extension hears `action.onClicked`. The app menu's
 * Extensions items and agents' `extension_popup` click it this way.
 */
import { CONTENT_INSET } from "@bark/protocol"
import type { Browser } from "./browser.ts"

/** The point the popup hangs from: a button's size, at the top right of the tab. */
const ANCHOR_SIZE = 32

/** Clicks the button of `extension`, of the profile whose session is `partition`, in the UI's page. */
export const clickExtensionButton = (
	browser: Pick<Browser["Service"], "window" | "uiPage">,
	partition: string,
	extension: string,
) => {
	const { width } = browser.window.contentSize()
	const details = {
		eventType: "click",
		extensionId: extension,
		tabId: -1,
		anchorRect: {
			x: width - CONTENT_INSET - ANCHOR_SIZE,
			y: CONTENT_INSET,
			width: ANCHOR_SIZE,
			height: ANCHOR_SIZE,
		},
	}
	return browser.uiPage.run(
		`window.browserAction.activate(${JSON.stringify(partition)}, ${JSON.stringify(details)})`,
	)
}
