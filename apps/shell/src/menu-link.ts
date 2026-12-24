/**
 * A link chosen in a page's own menu for a place only the browser has: beside its page in Split View, or
 * in a Little Arc. A host whose pages keep the engine's menu, with Bark's items put in it, sends each
 * choice here, as the page's menu on the Electron host calls the browser itself.
 */
import { privateOnScreen, ShellCommand } from "@bark/protocol"
import type { Browser } from "./browser.ts"
import { webAddress } from "./web-address.ts"

/** Where a menu's link opens: `source` is the page's own address, to show its source in a tab. */
export type LinkPlace = "split" | "little" | "source"

/**
 * `page` is the id of the page whose menu it was, and `address` its link as the page had it: only a web
 * address, with no name and password in it, is opened. `openLittleArc` is how the host opens one.
 */
export const openMenuLink =
	(browser: Browser["Service"], openLittleArc: (url: string) => void) =>
	(place: LinkPlace, page: number, address: string) => {
		const url = webAddress(address)?.href
		if (url === undefined) return
		if (place === "source") return void browser.openTab(`view-source:${url}`, true, "Today")
		const state = browser.state()
		const inPrivate = privateOnScreen(state)
		// A Little Arc is never the Private profile's, where the link then stays, in a tab.
		if (place === "little" && !inPrivate) return openLittleArc(url)
		const tab = state.tabs.find((each) => browser.contentsOf(each.id)?.id === page)
		// Only a tab can be split: a link from Peek or a Little Arc is a tab like any other. The Private
		// profile's pages are not told apart, so there the split is the active tab's.
		if (place === "little" || (tab === undefined && !inPrivate))
			return void browser.openTab(url, true, "Today")
		if (tab !== undefined && browser.activeTabId() !== tab.id)
			browser.run(ShellCommand.cases.SelectTab.make({ id: tab.id }))
		browser.run(ShellCommand.cases.SplitWithNewTab.make({ input: url }))
	}
