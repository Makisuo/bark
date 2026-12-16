/**
 * What the browser saves besides its profiles, permissions and downloads, each as the JSON file it is kept
 * in: the file's name, what its text reads as (a missing file, or one that is not what this writes, reads
 * as the value a first launch has), how much of it can be read (`recovery.ts`) and the text to write. A
 * file that is a list is read entry by entry, so one entry this build cannot read costs that entry alone.
 * Pure, so it is tested without Electron; `storage.ts` does the reading and writing.
 */
import {
	AddressBarPlace,
	AppIcon,
	clampSidebarWidth,
	clampWindowOpacity,
	DEFAULT_MEMORY_SAVER,
	DEFAULT_SEARCH_ENGINE,
	EMPTY_PALETTE_MEMORY,
	HistoryEntry,
	isSearchTemplate,
	addedSiteSearch,
	DEFAULT_LINK_ROUTING,
	LinkDestination,
	LinkRoute,
	LinkRouting,
	MAX_LINK_ROUTES,
	KeyBindings,
	knownBindings,
	NO_KEY_BINDINGS,
	MemorySaver,
	PaletteMemory,
	SearchEngine,
	SearchSuggestions,
	ShortcutPriority,
	type LiveFolder,
	SIDEBAR_WIDTH,
	SiteSearch,
	type SiteDarkMode,
} from "@bark/protocol"
import { AGENT_CHOICE_FILE, AgentChoiceJson, agentControlOn } from "@bark/control/paths"
import { Option, Schema } from "effect"
import { SavedLiveFolder, SavedLiveFolders } from "./live-folders.ts"
import { entryWise, listOf, wholly } from "./recovery.ts"
import { MAX_CLOSED_TABS, SavedClosedTab, SavedTabs, SavedTabsEntry } from "@bark/browser-state/tabs"
import { NO_SAVED_THEMES, normalize, SavedThemes } from "./themes.ts"

const LayoutJson = Schema.fromJsonString(
	Schema.Struct({
		sidebarWidth: Schema.Int,
		sidebarVisible: Schema.Boolean,
		/** Missing from a layout saved before there was a choice. */
		addressBar: Schema.optionalKey(AddressBarPlace),
		/** Missing from a layout saved before the window could be made see-through: solid. */
		windowOpacity: Schema.optionalKey(Schema.Finite),
		/** Missing from a layout saved before ⌘Q asked: it asks. */
		confirmQuit: Schema.optionalKey(Schema.Boolean),
		/**
		 * How eagerly tabs sleep. A string, so a mode a later Bark added falls back to the default rather than
		 * losing the rest of the layout. Missing from a layout saved before: the default.
		 */
		memorySaver: Schema.optionalKey(Schema.String),
		/** Only an explicit opt-in enables prereleases. */
		betaUpdates: Schema.optionalKey(Schema.Boolean),
		/** Missing from a layout saved before the search engine could be chosen: Google. */
		searchEngine: Schema.optionalKey(SearchEngine),
		/**
		 * Missing from a layout saved before keywords could be added: none. Each is decoded alone, so one
		 * edited by hand, or saved by a later Bark, goes without losing the rest of the layout.
		 */
		siteSearches: Schema.optionalKey(Schema.Array(Schema.Unknown)),
		/** A string, so a choice a later Bark added asks again. Missing from a layout saved before: it asks. */
		searchSuggestions: Schema.optionalKey(Schema.String),
		/** Off macOS, whether the sidebar draws the window's buttons. Missing from a layout saved before: it does. */
		windowButtonsShown: Schema.optionalKey(Schema.Boolean),
		/**
		 * The Dock's icon on macOS. A string, so one a later Bark added and this one does not know falls back
		 * to Bark's own rather than losing the rest of the layout. Missing from a layout saved before: Bark's.
		 */
		appIcon: Schema.optionalKey(Schema.String),
		/** Missing from a layout saved before the choice: sites set to Auto are darkened in Dark appearance. */
		darkenInDarkAppearance: Schema.optionalKey(Schema.Boolean),
		/** Missing from a layout saved before the tip: not shown yet. */
		sidebarTipShown: Schema.optionalKey(Schema.Boolean),
	}),
)
const decodeLayout = Schema.decodeUnknownOption(LayoutJson)
const isAppIcon = Schema.is(AppIcon)
const isMemorySaver = Schema.is(MemorySaver)
const isSearchSuggestions = Schema.is(SearchSuggestions)

const decodeSiteSearch = Schema.decodeUnknownOption(SiteSearch)

/**
 * The saved keywords as `AddSiteSearch` keeps them, one by one: one that doesn't decode, or was edited by
 * hand to search another host, goes; a keyword twice is kept once, and no more than `MAX_SITE_SEARCHES`.
 */
const keptSiteSearches = (saved: ReadonlyArray<unknown>): ReadonlyArray<SiteSearch> =>
	saved.reduce<ReadonlyArray<SiteSearch>>(
		(kept, each) =>
			Option.match(decodeSiteSearch(each), {
				onNone: () => kept,
				onSome: (search) => addedSiteSearch(kept, search) ?? kept,
			}),
		[],
	)
const DEFAULT_APP_ICON: AppIcon = "Default"

/** A layout saved before there was a choice had the address bar on top of the page, and keeps it there. */
const ADDRESS_BAR_BEFORE_CHOICE: AddressBarPlace = "TopBar"

/** The search engine saved, unless it is a custom one that cannot search: that searches Google. */
const searchEngineOf = (engine: SearchEngine | undefined): SearchEngine =>
	engine === undefined || (engine._tag === "Custom" && !isSearchTemplate(engine.template))
		? DEFAULT_SEARCH_ENGINE
		: engine

/**
 * The sidebar's width, whether it shows, where the address bar is, how solid the window's backdrop is,
 * whether ⌘Q asks before quitting, how eagerly tabs sleep, where the address field searches, off macOS whether the window's
 * buttons show, and on macOS the Dock's icon, kept across launches.
 */
export const savedLayout = {
	name: "layout.json",
	read: (text: string | undefined, initialAddressBar: AddressBarPlace = "Sidebar") =>
		Option.match(decodeLayout(text), {
			onNone: () => ({
				sidebarWidth: SIDEBAR_WIDTH,
				sidebarVisible: true,
				addressBar: initialAddressBar,
				windowOpacity: 1,
				confirmQuit: true,
				memorySaver: DEFAULT_MEMORY_SAVER,
				betaUpdates: false,
				searchEngine: DEFAULT_SEARCH_ENGINE,
				siteSearches: [],
				searchSuggestions: "Ask" as const,
				windowButtonsShown: true,
				appIcon: DEFAULT_APP_ICON,
				darkenInDarkAppearance: true,
				sidebarTipShown: false,
			}),
			onSome: (layout) => ({
				...layout,
				sidebarWidth: clampSidebarWidth(layout.sidebarWidth),
				addressBar: layout.addressBar ?? ADDRESS_BAR_BEFORE_CHOICE,
				windowOpacity: clampWindowOpacity(layout.windowOpacity ?? 1),
				confirmQuit: layout.confirmQuit ?? true,
				memorySaver:
					layout.memorySaver !== undefined && isMemorySaver(layout.memorySaver)
						? layout.memorySaver
						: DEFAULT_MEMORY_SAVER,
				betaUpdates: layout.betaUpdates ?? false,
				searchEngine: searchEngineOf(layout.searchEngine),
				siteSearches: keptSiteSearches(layout.siteSearches ?? []),
				searchSuggestions:
					layout.searchSuggestions !== undefined && isSearchSuggestions(layout.searchSuggestions)
						? layout.searchSuggestions
						: ("Ask" as const),
				windowButtonsShown: layout.windowButtonsShown ?? true,
				appIcon:
					layout.appIcon !== undefined && isAppIcon(layout.appIcon)
						? layout.appIcon
						: DEFAULT_APP_ICON,
				darkenInDarkAppearance: layout.darkenInDarkAppearance ?? true,
				sidebarTipShown: layout.sidebarTipShown ?? false,
			}),
		}),
	readable: wholly(decodeLayout),
	write: Schema.encodeSync(LayoutJson),
}

const KeyBindingsJson = Schema.fromJsonString(KeyBindings)
/** As written, but read with any priority, so one this Bark does not know leaves the rest standing. */
const decodeKeyBindings = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Struct({
			keys: KeyBindings.fields.keys,
			priorities: Schema.Record(Schema.String, Schema.String),
		}),
	),
)
const isShortcutPriority = Schema.is(ShortcutPriority)

/**
 * The user's shortcuts (Settings ▸ Shortcuts), Arc's `keybindings.json`: only what they changed. An action this
 * Bark does not have, keys it cannot bind or a priority it does not know are left out; a file that is not this
 * reads as no changes.
 */
export const savedKeyBindings = {
	name: "keybindings.json",
	read: (text: string | undefined): KeyBindings =>
		Option.match(decodeKeyBindings(text), {
			onNone: () => NO_KEY_BINDINGS,
			onSome: ({ keys, priorities }) =>
				knownBindings({
					keys,
					priorities: Object.fromEntries(
						Object.entries(priorities).filter((entry): entry is [string, ShortcutPriority] =>
							isShortcutPriority(entry[1]),
						),
					),
				}),
		}),
	readable: wholly(decodeKeyBindings),
	write: Schema.encodeSync(KeyBindingsJson),
}

const SeenIntroJson = Schema.fromJsonString(Schema.Struct({ played: Schema.Boolean }))
const decodeSeenIntro = Schema.decodeUnknownOption(SeenIntroJson)

/** Whether the profile has seen the intro, which plays the first time it launches. */
export const savedIntro = {
	name: "intro.json",
	read: (text: string | undefined) =>
		Option.match(decodeSeenIntro(text), { onNone: () => false, onSome: ({ played }) => played }),
	readable: wholly(decodeSeenIntro),
	write: Schema.encodeSync(SeenIntroJson),
}

/**
 * Whether agents may drive the browser over its control socket. Off until turned on in Settings ▸ Agents:
 * the socket lets whatever runs as the user drive every tab, so it is not open on a fresh install.
 */
export const savedAgent = {
	name: AGENT_CHOICE_FILE,
	read: agentControlOn,
	readable: wholly(Schema.decodeUnknownOption(AgentChoiceJson)),
	write: Schema.encodeSync(AgentChoiceJson),
}

const TelemetryJson = Schema.fromJsonString(
	Schema.Struct({
		/** A random id for this install, made on its first launch: who the usage events are about. */
		installId: Schema.NullOr(Schema.String),
		/** Whether the user lets Bark share how it is used, as the onboarding's welcome or Settings left it. */
		enabled: Schema.Boolean,
		/**
		 * Whether the user has been asked (`consent.ts`). Missing from a file saved before there was a question:
		 * that install keeps the choice it had.
		 */
		asked: Schema.optionalKey(Schema.Boolean),
		/** The version that last ran, so a launch on a newer one counts as an update. */
		version: Schema.NullOr(Schema.String),
		/** The UTC day the install last said it was open (`active.ts`). Missing from a file saved before. */
		active: Schema.optionalKey(Schema.NullOr(Schema.String)),
	}),
)
const decodeTelemetry = Schema.decodeUnknownOption(TelemetryJson)

export interface SavedTelemetry {
	readonly installId: string | null
	readonly enabled: boolean
	readonly asked: boolean
	readonly version: string | null
	readonly active: string | null
}

/**
 * The install's anonymous id and whether usage is shared (`telemetry.ts`). A first launch has not been
 * asked, and sends nothing until it is; the welcome offers sharing. A file that is there but cannot be read
 * counts as asked and off, so a choice to stop is never undone by a damaged file (unless its backup can be
 * read, which has the choice).
 */
export const savedTelemetry = {
	name: "telemetry.json",
	read: (text: string | undefined): SavedTelemetry =>
		Option.match(decodeTelemetry(text), {
			onNone: () => ({
				installId: null,
				enabled: text === undefined,
				asked: text !== undefined,
				version: null,
				active: null,
			}),
			onSome: (saved) => ({ ...saved, asked: saved.asked ?? true, active: saved.active ?? null }),
		}),
	readable: wholly(decodeTelemetry),
	write: (saved: SavedTelemetry) => Schema.encodeSync(TelemetryJson)(saved),
}

const ThemesJson = Schema.fromJsonString(SavedThemes)
const decodeThemes = Schema.decodeUnknownOption(ThemesJson)

/** The user's own and imported themes, and which one the window shows (`themes.ts`). */
export const savedThemes = {
	name: "themes.json",
	read: (text: string | undefined): SavedThemes =>
		Option.match(decodeThemes(text), { onNone: () => NO_SAVED_THEMES, onSome: normalize }),
	readable: wholly(decodeThemes),
	write: Schema.encodeSync(ThemesJson),
}

const tabs = listOf(Schema.decodeUnknownOption(SavedTabsEntry))

/**
 * A profile's tabs, Favorites, Pinned and Today, in the sidebar's order. A folder left out leaves its tabs
 * at the top of Pinned (`treeOfSaved`).
 */
export const savedTabs = {
	name: "sidebar.json",
	read: (text: string | undefined): SavedTabs => tabs.read(text),
	readable: tabs.readable,
	write: Schema.encodeSync(Schema.fromJsonString(SavedTabs)),
}

const closedTabs = listOf(Schema.decodeUnknownOption(SavedClosedTab))

/** A profile's closed tabs, the last on top, which ⇧⌘T brings back. */
export const savedClosedTabs = {
	name: "closed-tabs.json",
	read: (text: string | undefined): ReadonlyArray<SavedClosedTab> =>
		closedTabs.read(text).slice(-MAX_CLOSED_TABS),
	readable: closedTabs.readable,
	write: Schema.encodeSync(Schema.fromJsonString(Schema.Array(SavedClosedTab))),
}

const liveFolders = listOf(Schema.decodeUnknownOption(SavedLiveFolder))
const encodeLiveFolders = Schema.encodeSync(Schema.fromJsonString(SavedLiveFolders))

/** A profile's live folders. Their items are not saved: read back, each waits for its first read. */
export const savedLiveFolders = {
	name: "live-folders.json",
	read: (text: string | undefined): Array<Omit<LiveFolder, "profile">> =>
		liveFolders.read(text).map((saved) => ({
			...saved,
			status: "Loading",
			error: null,
			items: [],
		})),
	readable: liveFolders.readable,
	write: (folders: ReadonlyArray<Omit<LiveFolder, "profile">>) =>
		encodeLiveFolders(
			folders.map(({ id, source, name, collapsed }) => ({ id, source, name, collapsed })),
		),
}

const PinnedExtensionsJson = Schema.fromJsonString(Schema.Struct({ pinned: Schema.Array(Schema.String) }))
const decodePinnedExtensions = Schema.decodeUnknownOption(PinnedExtensionsJson)
const encodePinnedExtensions = Schema.encodeSync(PinnedExtensionsJson)

/**
 * The extensions whose buttons show in a profile's address bar, by id. A profile that never saved them
 * reads as none: it is from before extensions could be pinned, and keeps them all there.
 */
export const savedPinnedExtensions = {
	name: "extensions.json",
	read: (text: string | undefined): Option.Option<ReadonlySet<string>> =>
		Option.map(decodePinnedExtensions(text), ({ pinned }) => new Set(pinned)),
	readable: wholly(decodePinnedExtensions),
	write: (pinned: ReadonlySet<string>) => encodePinnedExtensions({ pinned: [...pinned] }),
}

const DarkSitesJson = Schema.fromJsonString(
	Schema.Struct({
		/** The sites set to Dark. */
		sites: Schema.Array(Schema.String),
		/** The sites set to Light. Missing from a file saved before a site could be: none. */
		light: Schema.optionalKey(Schema.Array(Schema.String)),
	}),
)
const decodeDarkSites = Schema.decodeUnknownOption(DarkSitesJson)
const encodeDarkSites = Schema.encodeSync(DarkSitesJson)

/** What a site is set to in its site controls, where it is not `Auto` (`SiteDarkMode`). */
export type DarkSiteSetting = Exclude<SiteDarkMode, "Auto">

/**
 * The sites a profile has set to Dark or Light in the site controls (`AutoDarkMode`), each as `boostHostOf`
 * names it; every other site is `Auto`. A profile that never saved any, or whose file does not read, has
 * none. A site in both lists is Dark.
 */
export const savedDarkSites = {
	name: "dark-sites.json",
	read: (text: string | undefined): ReadonlyMap<string, DarkSiteSetting> =>
		Option.match(decodeDarkSites(text), {
			onNone: () => new Map(),
			onSome: ({ sites, light = [] }) =>
				new Map<string, DarkSiteSetting>([
					...light.map((site) => [site, "Light"] as const),
					...sites.map((site) => [site, "Dark"] as const),
				]),
		}),
	readable: wholly(decodeDarkSites),
	write: (settings: ReadonlyMap<string, DarkSiteSetting>) => {
		const set = (setting: DarkSiteSetting) =>
			[...settings].flatMap(([site, each]) => (each === setting ? [site] : [])).toSorted()
		return encodeDarkSites({ sites: set("Dark"), light: set("Light") })
	},
}

const history = listOf(Schema.decodeUnknownOption(HistoryEntry))

const PaletteMemoryJson = Schema.fromJsonString(PaletteMemory)
const decodePaletteMemory = Schema.decodeUnknownOption(PaletteMemoryJson)

/** What a profile's palette learned (`@bark/protocol`'s `palette-memory.ts`); none until it learns. */
export const savedPaletteMemory = {
	name: "palette.json",
	read: (text: string | undefined): PaletteMemory =>
		Option.getOrElse(decodePaletteMemory(text), () => EMPTY_PALETTE_MEMORY),
	readable: wholly(decodePaletteMemory),
	write: Schema.encodeSync(PaletteMemoryJson),
}

/** A profile's browsing history, newest first (`@bark/protocol`'s `history.ts`). */
export const savedHistory = {
	name: "history.json",
	read: (text: string | undefined): ReadonlyArray<HistoryEntry> => history.read(text),
	readable: history.readable,
	write: Schema.encodeSync(Schema.fromJsonString(Schema.Array(HistoryEntry))),
}

const LinkRoutingJson = Schema.fromJsonString(LinkRouting)
/** Read route by route, so one this Bark cannot read (a later one's) is dropped rather than all of them. */
const decodeLooseLinkRouting = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Struct({ routes: Schema.Array(Schema.Unknown), fallback: Schema.optionalKey(Schema.Unknown) }),
	),
)
const decodeLinkRoute = Schema.decodeUnknownOption(LinkRoute)
const decodeLinkDestination = Schema.decodeUnknownOption(LinkDestination)

/**
 * Air Traffic Control's routes (Settings ▸ General ▸ Air Traffic Control), for every profile. Before any is saved, Arc's
 * own: Google Meet in a tab, the rest in a Little Arc; once saved, a route removed stays removed.
 */
export const savedLinkRouting = {
	name: "link-routes.json",
	read: (text: string | undefined): LinkRouting =>
		Option.match(decodeLooseLinkRouting(text), {
			onNone: () => DEFAULT_LINK_ROUTING,
			onSome: ({ routes, fallback }) => ({
				routes: routes
					.flatMap((route) => Option.toArray(decodeLinkRoute(route)))
					.slice(0, MAX_LINK_ROUTES),
				fallback: Option.getOrElse(
					decodeLinkDestination(fallback),
					() => DEFAULT_LINK_ROUTING.fallback,
				),
			}),
		}),
	readable: entryWise(
		(text) => Option.map(decodeLooseLinkRouting(text), ({ routes }) => routes),
		(route) => Option.isSome(decodeLinkRoute(route)),
	),
	write: Schema.encodeSync(LinkRoutingJson),
}
