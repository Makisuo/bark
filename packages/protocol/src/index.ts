/**
 * What the shell (Electron's main process) and the browser UI (an Effect UI page in its own view) say to
 * each other. The shell owns the tabs and sends the whole `BrowserState` on every change; the UI sends
 * `ShellCommand`s back. Both sides decode what they receive with these Schemas.
 */
import { Schema } from "effect"

export const TabId = Schema.String.pipe(Schema.brand("TabId"))
export type TabId = typeof TabId.Type

/**
 * Where a tab sits in the sidebar, as in Arc: `Favorite`s are the icon grid at the top, `Pinned` tabs
 * stay above the divider, and `Today` holds everything else, newest first, until it is cleared.
 */
export const TabZone = Schema.Literals(["Favorite", "Pinned", "Today"])
export type TabZone = typeof TabZone.Type

export const Tab = Schema.Struct({
	id: TabId,
	url: Schema.String,
	title: Schema.String,
	zone: TabZone,
	favicon: Schema.NullOr(Schema.String),
	loading: Schema.Boolean,
	canGoBack: Schema.Boolean,
	canGoForward: Schema.Boolean,
})
export type Tab = typeof Tab.Type

export const Extension = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	version: Schema.String,
})
export type Extension = typeof Extension.Type

export const BrowserState = Schema.Struct({
	tabs: Schema.Array(Tab),
	activeTabId: Schema.NullOr(TabId),
	extensions: Schema.Array(Extension),
	/** Whether the sidebar shows; when it is hidden (Cmd+S) the active tab takes the whole window. */
	sidebarVisible: Schema.Boolean,
	/** The sidebar's width in CSS pixels, between `SIDEBAR_MIN_WIDTH` and `SIDEBAR_MAX_WIDTH`. */
	sidebarWidth: Schema.Int,
	/** The `Electron.Session` partition tabs and extensions live in, for `<browser-action-list>`. */
	partition: Schema.String,
})
export type BrowserState = typeof BrowserState.Type

export const ShellCommand = Schema.TaggedUnion({
	OpenTab: { input: Schema.String },
	SelectTab: { id: TabId },
	CloseTab: { id: TabId },
	NavigateTab: { id: TabId, input: Schema.String },
	GoBack: { id: TabId },
	GoForward: { id: TabId },
	Reload: { id: TabId },
	/** Puts the tab in `zone` before the tab now at `index` in it, or at its end. */
	MoveTab: { id: TabId, zone: TabZone, index: Schema.Int },
	/** Closes every `Today` tab. */
	ClearToday: {},
	ToggleSidebar: {},
	/** The user pressed the sidebar's edge; `EndSidebarResize` follows when they let go. */
	BeginSidebarResize: {},
	/** The sidebar's edge moved to `width`; the shell clamps it. */
	ResizeSidebar: { width: Schema.Int },
	EndSidebarResize: {},
	/** Opens the tab's native context menu at the pointer. */
	ShowTabMenu: { id: TabId },
})
export type ShellCommand = typeof ShellCommand.Type

/** Something the shell's menu asks the UI to do, such as Cmd+L focusing the address field. */
export const UiRequest = Schema.Literals(["FocusAddress", "OpenNewTabPrompt"])
export type UiRequest = typeof UiRequest.Type

export { Channel } from "./channels.ts"

/** The sidebar's width in CSS pixels until the user resizes it: the active tab sits to its right. */
export const SIDEBAR_WIDTH = 260
export const SIDEBAR_MIN_WIDTH = 200
export const SIDEBAR_MAX_WIDTH = 440

export const clampSidebarWidth = (width: number) =>
	Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)))

/** How long showing or hiding the sidebar takes; the UI's CSS and the shell's tab animation share it. */
export const SIDEBAR_ANIMATION_MS = 260
/** The gap around the active tab, so the window's background frames it. */
export const CONTENT_INSET = 8

/** `https://…`, `chrome-extension://…`, or a scheme with no authority (`about:`, `data:`, `mailto:`). */
const SCHEME = /^([a-z][a-z0-9+.-]*:\/\/|(about|data|mailto|javascript|blob|view-source):)/i
const HOST_LIKE = /^(localhost|[\w-]+(\.[\w-]+)+|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/.*)?$/i

/**
 * Turns what the user typed in the address field into a URL: a URL as is, a bare host gets `https://`
 * (`http://` for localhost and IP addresses), and anything else is a search.
 */
export const resolveInput = (input: string): string => {
	const text = input.trim()
	if (text === "") return "about:blank"
	if (SCHEME.test(text) && !text.includes(" ")) return text
	if (!text.includes(" ") && HOST_LIKE.test(text)) {
		const local = /^(localhost|\d{1,3}(\.\d{1,3}){3})/i.test(text)
		return `${local ? "http" : "https"}://${text}`
	}
	return `https://www.google.com/search?q=${encodeURIComponent(text)}`
}
