/**
 * What the browser saves besides its profiles, permissions and downloads, each as the JSON file it is kept
 * in: the file's name, what its text reads as (a missing file, or one that is not what this writes, reads
 * as the value a first launch has) and the text to write. Pure, so it is tested without Electron;
 * `storage.ts` does the reading and writing.
 */
import {
	AddressBarPlace,
	clampSidebarWidth,
	clampWindowOpacity,
	DEFAULT_SEARCH_ENGINE,
	HistoryEntry,
	isSearchTemplate,
	SearchEngine,
	type LiveFolder,
	SIDEBAR_WIDTH,
} from "@bark/protocol"
import { Option, Schema } from "effect"
import { SavedLiveFolders } from "./live-folders.ts"
import { MAX_CLOSED_TABS, SavedClosedTab, SavedTabs } from "./tabs.ts"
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
		/** Missing from a layout saved before the search engine could be chosen: Google. */
		searchEngine: Schema.optionalKey(SearchEngine),
	}),
)
const decodeLayout = Schema.decodeUnknownOption(LayoutJson)

/** Where the address bar is until it is moved: at the top of the sidebar, as Arc has it. */
const DEFAULT_ADDRESS_BAR: AddressBarPlace = "Sidebar"

/** A layout saved before there was a choice had the address bar on top of the page, and keeps it there. */
const ADDRESS_BAR_BEFORE_CHOICE: AddressBarPlace = "TopBar"

/** The search engine saved, unless it is a custom one that cannot search: that searches Google. */
const searchEngineOf = (engine: SearchEngine | undefined): SearchEngine =>
	engine === undefined || (engine._tag === "Custom" && !isSearchTemplate(engine.template))
		? DEFAULT_SEARCH_ENGINE
		: engine

/**
 * The sidebar's width, whether it shows, where the address bar is, how solid the window's backdrop is,
 * whether ⌘Q asks before quitting and where the address field searches, kept across launches.
 */
export const savedLayout = {
	name: "layout.json",
	read: (text: string | undefined) =>
		Option.match(decodeLayout(text), {
			onNone: () => ({
				sidebarWidth: SIDEBAR_WIDTH,
				sidebarVisible: true,
				addressBar: DEFAULT_ADDRESS_BAR,
				windowOpacity: 1,
				confirmQuit: true,
				searchEngine: DEFAULT_SEARCH_ENGINE,
			}),
			onSome: (layout) => ({
				...layout,
				sidebarWidth: clampSidebarWidth(layout.sidebarWidth),
				addressBar: layout.addressBar ?? ADDRESS_BAR_BEFORE_CHOICE,
				windowOpacity: clampWindowOpacity(layout.windowOpacity ?? 1),
				confirmQuit: layout.confirmQuit ?? true,
				searchEngine: searchEngineOf(layout.searchEngine),
			}),
		}),
	write: Schema.encodeSync(LayoutJson),
}

const SeenIntroJson = Schema.fromJsonString(Schema.Struct({ played: Schema.Boolean }))
const decodeSeenIntro = Schema.decodeUnknownOption(SeenIntroJson)

/** Whether the profile has seen the intro, which plays the first time it launches. */
export const savedIntro = {
	name: "intro.json",
	read: (text: string | undefined) =>
		Option.match(decodeSeenIntro(text), { onNone: () => false, onSome: ({ played }) => played }),
	write: Schema.encodeSync(SeenIntroJson),
}

const AgentJson = Schema.fromJsonString(Schema.Struct({ enabled: Schema.Boolean }))
const decodeAgent = Schema.decodeUnknownOption(AgentJson)

/** Whether agents may drive the browser over its control socket. On unless turned off. */
export const savedAgent = {
	name: "agent.json",
	read: (text: string | undefined) =>
		Option.match(decodeAgent(text), { onNone: () => true, onSome: ({ enabled }) => enabled }),
	write: Schema.encodeSync(AgentJson),
}

const TelemetryJson = Schema.fromJsonString(
	Schema.Struct({
		/** A random id for this install, made on its first launch: who the usage events are about. */
		installId: Schema.NullOr(Schema.String),
		/** Whether the user lets Bark share how it is used. On unless turned off in Settings. */
		enabled: Schema.Boolean,
		/** The version that last ran, so a launch on a newer one counts as an update. */
		version: Schema.NullOr(Schema.String),
	}),
)
const decodeTelemetry = Schema.decodeUnknownOption(TelemetryJson)
export type SavedTelemetry = typeof TelemetryJson.Type

/**
 * The install's anonymous id and whether usage is shared (`telemetry.ts`). A first launch shares; a file
 * that is there but cannot be read does not, so a choice to stop is never undone by a damaged file.
 */
export const savedTelemetry = {
	name: "telemetry.json",
	read: (text: string | undefined): SavedTelemetry =>
		Option.getOrElse(decodeTelemetry(text), () => ({
			installId: null,
			enabled: text === undefined,
			version: null,
		})),
	write: Schema.encodeSync(TelemetryJson),
}

const ThemesJson = Schema.fromJsonString(SavedThemes)
const decodeThemes = Schema.decodeUnknownOption(ThemesJson)

/** The user's own and imported themes, and which one the window shows (`themes.ts`). */
export const savedThemes = {
	name: "themes.json",
	read: (text: string | undefined): SavedThemes =>
		Option.match(decodeThemes(text), { onNone: () => NO_SAVED_THEMES, onSome: normalize }),
	write: Schema.encodeSync(ThemesJson),
}

const TabsJson = Schema.fromJsonString(SavedTabs)
const decodeTabs = Schema.decodeUnknownOption(TabsJson)

/** A profile's tabs, Favorites, Pinned and Today, in the sidebar's order. */
export const savedTabs = {
	name: "sidebar.json",
	read: (text: string | undefined): SavedTabs => Option.getOrElse(decodeTabs(text), () => []),
	write: Schema.encodeSync(TabsJson),
}

const ClosedTabsJson = Schema.fromJsonString(Schema.Array(SavedClosedTab))
const decodeClosedTabs = Schema.decodeUnknownOption(ClosedTabsJson)

/** A profile's closed tabs, the last on top, which ⇧⌘T brings back. */
export const savedClosedTabs = {
	name: "closed-tabs.json",
	read: (text: string | undefined): ReadonlyArray<SavedClosedTab> =>
		Option.getOrElse(decodeClosedTabs(text), () => []).slice(-MAX_CLOSED_TABS),
	write: Schema.encodeSync(ClosedTabsJson),
}

const LiveFoldersJson = Schema.fromJsonString(SavedLiveFolders)
const decodeLiveFolders = Schema.decodeUnknownOption(LiveFoldersJson)
const encodeLiveFolders = Schema.encodeSync(LiveFoldersJson)

/** A profile's live folders. Their items are not saved: read back, each waits for its first read. */
export const savedLiveFolders = {
	name: "live-folders.json",
	read: (text: string | undefined): Array<Omit<LiveFolder, "profile">> =>
		Option.getOrElse(decodeLiveFolders(text), () => []).map((saved) => ({
			...saved,
			status: "Loading",
			error: null,
			items: [],
		})),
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
	write: (pinned: ReadonlySet<string>) => encodePinnedExtensions({ pinned: [...pinned] }),
}

const HistoryJson = Schema.fromJsonString(Schema.Array(HistoryEntry))
/** Each entry on its own, so one that is not what this writes costs that entry, not the whole history. */
const decodeEntries = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.Unknown)))
const decodeEntry = Schema.decodeUnknownOption(HistoryEntry)

/** A profile's browsing history, newest first (`@bark/protocol`'s `history.ts`). */
export const savedHistory = {
	name: "history.json",
	read: (text: string | undefined): ReadonlyArray<HistoryEntry> =>
		Option.getOrElse(decodeEntries(text), () => []).flatMap((each) =>
			Option.match(decodeEntry(each), { onNone: () => [], onSome: (entry) => [entry] }),
		),
	write: Schema.encodeSync(HistoryJson),
}
