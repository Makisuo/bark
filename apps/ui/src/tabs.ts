/** How a tab is written in the sidebar and the command palette. */
import type { BrowserState, Tab } from "@bark/protocol"

export const activeTab = (browser: BrowserState | null): Tab | undefined =>
	browser === null ? undefined : browser.tabs.find((tab) => tab.id === browser.activeTabId)

/** What the address shows at rest: the site's host, as Arc does, or the URL when it has none. */
export const displayAddress = (url: string) => {
	if (!URL.canParse(url)) return url
	const parsed = new URL(url)
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return url === "about:blank" ? "" : url
	return parsed.host.replace(/^www\./, "")
}

/** A tab's or a visited page's name: its title, else its address. */
export const titleOf = (page: Pick<Tab, "title" | "url">) =>
	page.title === "" ? displayAddress(page.url) || "New Tab" : page.title
