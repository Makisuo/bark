/**
 * What the user chose about the window's layout and its settings, kept across launches in `layout.json`
 * (`saved.ts`): the sidebar's width and whether it shows, where the address bar is, how solid the window
 * is, whether ⌘Q asks, how eagerly tabs sleep, where the address field searches and the keywords that
 * search a site, whether the drawn window buttons show, the Dock's icon, and whether sites set to Auto are
 * darkened in Dark appearance.
 */
import {
	type AddressBarPlace,
	type AppIcon,
	isSearchTemplate,
	type MemorySaver,
	type SearchEngine,
	type SearchSuggestions,
	type SiteSearch,
} from "@bark/protocol"

export interface LayoutPrefs {
	readonly sidebarWidth: number
	readonly sidebarVisible: boolean
	readonly addressBar: AddressBarPlace
	/** How solid the window's backdrop is (Settings ▸ Appearance); below 1 the desktop shows through. */
	readonly windowOpacity: number
	/** Whether ⌘Q asks before quitting (Settings ▸ General). */
	readonly confirmQuit: boolean
	/** How eagerly background tabs sleep to free memory (Settings ▸ General). */
	readonly memorySaver: MemorySaver
	/** Include beta releases in automatic and manual updates (Settings ▸ About). */
	readonly betaUpdates: boolean
	/** Where the address field searches what is not an address (Settings ▸ General). */
	readonly searchEngine: SearchEngine
	/** The user's site searches and shortcuts, which the palette's keywords name (Settings ▸ General). */
	readonly siteSearches: ReadonlyArray<SiteSearch>
	/** Whether the palette shows the search engine's suggestions (its notice, Settings ▸ General). */
	readonly searchSuggestions: SearchSuggestions
	/**
	 * Whether the UI shows the buttons it draws (Settings ▸ General), which a tiling window manager's user
	 * does without: its keys move, resize and close the window.
	 */
	readonly windowButtonsShown: boolean
	/** Bark's icon in the Dock, on macOS (Settings ▸ Appearance). */
	readonly appIcon: AppIcon
	/**
	 * Whether a site set to Auto in its site controls is drawn dark while the system is in Dark appearance
	 * (Settings ▸ Appearance).
	 */
	readonly darkenInDarkAppearance: boolean
	/** Whether the tip that ⌘S shows the sidebar was shown, the first time a drag of its edge hid it. */
	readonly sidebarTipShown: boolean
}

/** Whether two search engines search in the same place. */
const sameSearchEngine = (a: SearchEngine, b: SearchEngine) =>
	a._tag === "Custom" ? b._tag === "Custom" && a.template === b.template : a._tag === b._tag

/** The search engine as it is kept: a custom one trimmed, and `undefined` for one that cannot search. */
export const keptSearchEngine = (engine: SearchEngine): SearchEngine | undefined => {
	if (engine._tag !== "Custom") return engine
	if (!isSearchTemplate(engine.template)) return undefined
	return { _tag: "Custom", template: engine.template.trim() }
}

const same = (a: LayoutPrefs, b: LayoutPrefs) =>
	a.sidebarWidth === b.sidebarWidth &&
	a.sidebarVisible === b.sidebarVisible &&
	a.addressBar === b.addressBar &&
	a.windowOpacity === b.windowOpacity &&
	a.confirmQuit === b.confirmQuit &&
	a.memorySaver === b.memorySaver &&
	a.betaUpdates === b.betaUpdates &&
	sameSearchEngine(a.searchEngine, b.searchEngine) &&
	(a.siteSearches === b.siteSearches ||
		JSON.stringify(a.siteSearches) === JSON.stringify(b.siteSearches)) &&
	a.searchSuggestions === b.searchSuggestions &&
	a.windowButtonsShown === b.windowButtonsShown &&
	a.appIcon === b.appIcon &&
	a.darkenInDarkAppearance === b.darkenInDarkAppearance &&
	a.sidebarTipShown === b.sidebarTipShown

/** The prefs with `patch` applied, or `undefined` when it changes none of them. */
export const changedLayout = (prefs: LayoutPrefs, patch: Partial<LayoutPrefs>): LayoutPrefs | undefined => {
	const next = { ...prefs, ...patch }
	return same(prefs, next) ? undefined : next
}
