/** How a tab is written in the sidebar and the command palette. */
import { type BrowserState, type Tab, titleFrom } from "@bark/protocol"

export const activeTab = (browser: BrowserState | null): Tab | undefined =>
	browser === null ? undefined : browser.tabs.find((tab) => tab.id === browser.activeTabId)

/**
 * Addresses already worked out. Every row asks on every render, and parsing a URL a thousand times a
 * frame is what made a long sidebar slow; past this many it starts over rather than growing.
 */
const addresses = new Map<string, string>()
const ADDRESSES_KEPT = 4096

/** What the address shows at rest: the site's host, as Arc does, or the URL when it has none. */
export const displayAddress = (url: string) => {
	const known = addresses.get(url)
	if (known !== undefined) return known
	if (addresses.size >= ADDRESSES_KEPT) addresses.clear()
	const shown = addressOf(url)
	addresses.set(url, shown)
	return shown
}

const addressOf = (url: string) => {
	const parsed = URL.parse(url)
	if (parsed === null) return url
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return url === "about:blank" ? "" : url
	return parsed.host.replace(/^www\./, "")
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/**
 * The first character of a text, whole. A code unit is half of an emoji: a title that begins with
 * one gave a tile half a surrogate pair, which is not text.
 */
export const firstGlyph = (text: string) => {
	for (const { segment } of graphemes.segment(text)) return segment
	return ""
}

/** A tab's or a visited page's name: the one it was given, else its title, else its address. */
export const titleOf = (page: Pick<Tab, "title" | "url"> & { readonly name?: string | null }) =>
	page.name !== undefined && page.name !== null
		? page.name
		: titleFrom(page.title) === ""
			? displayAddress(page.url) || "New Tab"
			: page.title
