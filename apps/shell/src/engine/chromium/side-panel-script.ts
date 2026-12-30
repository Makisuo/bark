/**
 * What an extension's side panel is told of itself. Chrome's extension system gives the panel's page, an
 * Alloy-style CEF browser, a tab id, so `tabs.getCurrent` answers with a tab in no window (`windowId` -1).
 * In Chrome a side panel is no tab and `getCurrent` answers `undefined`, which extensions tell a panel from
 * their page opened in a tab by. `tabs.query` and `windows.getCurrent` are right as Chrome answers them.
 */

type Answer = ((tab: undefined) => void) | undefined

/** Installed in the panel's page, as its source, so it names nothing outside itself. */
function install() {
	// SAFETY: the panel is an extension page, whose `chrome.tabs`, when it has one, has `getCurrent`.
	const tabs = (
		globalThis as {
			chrome?: { tabs?: { getCurrent: (callback?: Answer) => Promise<undefined> | undefined } }
		}
	).chrome?.tabs
	if (tabs === undefined) return
	tabs.getCurrent = (callback) => {
		const none = Promise.resolve(undefined)
		if (callback === undefined) return none
		void none.then(callback)
		return undefined
	}
}

/** The script a side panel's page runs before its own. */
export const SIDE_PANEL_SCRIPT = `(${install.toString()})();`

/** Whether the script ran in the page's document: its `tabs.getCurrent` is not Chrome's own. */
export const SIDE_PANEL_TOLD = `!String(globalThis.chrome?.tabs?.getCurrent).includes("[native code]")`
