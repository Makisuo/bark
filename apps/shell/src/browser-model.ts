/**
 * What the browser (`browser.ts`) keeps of its profiles and tabs while it runs, and what can be read off a
 * tab without the rest of the browser.
 */
import {
	type Boost,
	type ExtensionInstall,
	DEFAULT_PROFILE_ID,
	EMPTY_PALETTE_MEMORY,
	type HistoryEntry,
	type PaletteMemory,
	type LiveFolder,
	type LittleArcId,
	type FrameMedia,
	type MediaReport,
	type PageProblem,
	type ProfileIcon,
	type ProfileId,
	type TabId,
	type TabZone,
	type ThemeColor,
	type ThemeId,
	type Toast,
} from "@bark/protocol"
import { type Fiber, Option, type Scope } from "effect"
import { join } from "node:path"
import type { ModHost, SavedMod } from "./mods.ts"
import { savedBoosts } from "./boosts.ts"
import type { EngineName, HostWindow, Page, PageHistory, Session, View } from "@bark/engine"
import type { Decision } from "./permissions.ts"
import type { FaviconMemory } from "./favicon-memory.ts"
import type { VisitStore } from "./visit-store.ts"
import type { BrowserAction, SidebarState } from "@bark/browser-state"
import { type DarkSiteSetting, savedDarkSites, savedLiveFolders, savedPinnedExtensions } from "./saved.ts"
import type { Pin } from "./pinned-page.ts"
import { noSiteEngines, type SiteEngines } from "./site-engines.ts"

/**
 * A profile while the browser runs: its session with its extensions, its tabs in the sidebar's order,
 * and what it remembers of its own (the tab it shows, pinned extensions, site permissions).
 */
export interface Profile extends SidebarState {
	/** The tab the main window has selected. Code that knows its window asks `selectedIn` instead. */
	readonly activeTabId: TabId | null
	readonly dispatch: (action: BrowserAction) => boolean
	readonly id: ProfileId
	/**
	 * Whether it is the Private profile (`private.ts`): its session is in memory, and nothing of its own
	 * is written. Its directory is sealed (`Storage.seal`) and never made.
	 */
	readonly private: boolean
	name: string
	/** Its theme, which fills the window while it is the active profile. */
	themeId: ThemeId
	icon: ProfileIcon
	/** Whether its Pinned section is collapsed under its name, saved in `profiles.json`. */
	pinnedCollapsed: boolean
	/**
	 * Where its files are: `sidebar.json`, `extensions.json`, `site-permissions.json`, `boosts.json`,
	 * `Extensions/`.
	 */
	readonly dir: string
	/** Its cookies, storage and extensions, in the engine. */
	readonly session: Session
	/** Store progress and failures belong to the session that requested the install. */
	extensionInstall: ExtensionInstall | null
	/**
	 * What it holds while it is in the browser: its session's listeners, and what hears its extensions
	 * change. A child of the browser's scope, closed when the profile is deleted or, the Private one, closed.
	 */
	readonly scope: Scope.Closeable
	pinned: ReadonlySet<string>
	decisions: ReadonlyArray<Decision>
	/** The profile's Bark extensions and their running feeds. */
	readonly mods: ModHost
	/** What the user changed about sites for themselves (`boosts.ts`). */
	boosts: ReadonlyArray<Boost>
	/**
	 * Which engine the sites it chose for open in, with both in the window (`site-engines.ts`), saved to its
	 * own `site-engines.json`. The Private profile's are its own and in memory only.
	 */
	siteEngines: SiteEngines
	/** The sites set to Dark or Light in their site controls (`savedDarkSites`); every other one is Auto. */
	darkSites: ReadonlyMap<string, DarkSiteSetting>
	/** Its live folders, above its Pinned tabs, in the sidebar's order. */
	liveFolders: Array<Omit<LiveFolder, "profile">>
	readonly journal: VisitStore | undefined
	/** The pages it visited, newest first, saved to `history.json`. */
	history: ReadonlyArray<HistoryEntry>
	/** What its palette learned: picks, switches and actions run, saved to `palette.json`. */
	palette: PaletteMemory
	/** The icons its pages last showed, by page and site, which a tab keeps while its page loads. */
	readonly icons: FaviconMemory
	/**
	 * The tab `extensions.tabAdded` is registering. The extensions activate every tab they are given and
	 * call back `selectTab`, which would select background tabs; `openTab` decides that instead.
	 */
	adding: TabId | null
}

/** Where a profile's extensions live; the default profile keeps them where they were before profiles. */
export const extensionsPathOf = ({ id, dir }: Pick<Profile, "id" | "dir">) =>
	id === DEFAULT_PROFILE_ID ? undefined : join(dir, "Extensions")

/**
 * Where the Private profile's own extensions are while it is open, outside its sealed directory: Chromium
 * loads an extension only from a folder. The folder goes when it closes, and any left by a crash at launch.
 */
export const privateExtensionsRoot = (userData: string) => join(userData, "Private Extensions")

export const pinnedExtensionsFile = (profile: Profile) => join(profile.dir, savedPinnedExtensions.name)
export const liveFoldersFile = (profile: Profile) => join(profile.dir, savedLiveFolders.name)
/** What each site was allowed or refused in the site controls (`permissions.ts`). */
export const sitePermissionsFile = (profile: Profile) => join(profile.dir, "site-permissions.json")
export const boostsFile = (profile: Profile) => join(profile.dir, savedBoosts.name)
export const darkSitesFile = (profile: Profile) => join(profile.dir, savedDarkSites.name)

/** What a profile saved of its own, read before it starts. */
export interface SavedProfile {
	readonly liveFolders: Profile["liveFolders"]
	/** None for a profile from before extensions could be pinned. */
	readonly pinned: Option.Option<ReadonlySet<string>>
	readonly decisions: ReadonlyArray<Decision>
	readonly history: ReadonlyArray<HistoryEntry>
	readonly palette: PaletteMemory
	readonly mods: ReadonlyArray<SavedMod>
	readonly boosts: ReadonlyArray<Boost>
	readonly siteEngines: SiteEngines
	readonly darkSites: ReadonlyMap<string, DarkSiteSetting>
}

/** What the Private profile starts with: nothing. */
export const NOTHING_SAVED: SavedProfile = {
	liveFolders: [],
	pinned: Option.some(new Set()),
	decisions: [],
	history: [],
	palette: EMPTY_PALETTE_MEMORY,
	boosts: [],
	darkSites: new Map(),
	mods: [],
	siteEngines: noSiteEngines,
}

/** Where a sleeping tab was in its history, so it wakes with Back and Forward as they were. */
export type History = PageHistory

export interface OpenTab {
	/** Stable across restores, unlike the window-local tab id. Assigned on first sync. */
	syncId?: string
	/** What its place in the shared grid is saved under, once it has been a Favorite there. */
	favoriteKey?: string
	/**
	 * Set on the page a profile opened another profile's Favorite in: the original's `favoriteKey`, and
	 * whether the page was a Today tab first. It is in the Favorite zone, but not one of the profile's own.
	 */
	shared?: { readonly from: string; readonly returnToToday: boolean }
	readonly id: TabId
	readonly profile: Profile
	/**
	 * The engine its page is in, or opens in as it wakes (`tab-engines.ts`): set as it opens, as a page is
	 * attached, as it goes home, and as it switches engine.
	 */
	engine: EngineName
	/**
	 * While it switches engine and its old page may still ask to stay (`beforeunload`): what swaps in the
	 * page of the other engine once the old one lets go; `null` otherwise.
	 */
	switching: (() => void) | null
	/**
	 * The source from which its next page takes the site's cookies from the engine it leaves: set as it switches engine on
	 * the site it was on, which has the fresher sign-in, and spent as that page loads.
	 */
	signInSource: EngineName | null
	/** Its view, or `null` while it sleeps. */
	view: View | null
	/** Its page, `null` while it sleeps. */
	contents: Page | null
	/** What hears its page's events (`attach`), interrupted with the page (`closePage`). */
	watcher: Fiber.Fiber<void> | null
	/**
	 * The URL and title it sleeps with. Awake, `url` is what it was opened with until the first
	 * navigation commits.
	 */
	url: string
	title: string
	favicon: string | null
	/**
	 * The name the user gave it (Rename Tab…), shown in place of its page's title while it is a Favorite or
	 * Pinned; `null` for none.
	 */
	name: string | null
	/**
	 * The page a Favorite or Pinned tab is pinned to (`pinned-page.ts`), which closing it goes back to;
	 * `null` for a Today tab. A tab coming into Favorites or Pinned is pinned to the page it is on.
	 */
	pin: Pin | null
	/**
	 * Set while its page loads its pinned page, so the page that load comes to rest on counts as home
	 * (`Pin.landed`) when the pin redirects.
	 */
	homing: boolean
	/**
	 * Until when (clock millis) a move within the document it landed on home keeps the tab home: an app
	 * that puts its own route or fragment on its address as it starts (`#inbox`, `/` to `/home`) is still on
	 * its pinned page. `0` once that time is past or it was never home.
	 */
	homeUntil: number
	/** Its history when it was put to sleep, or `null` for a tab that has not had a page yet. */
	history: History | null
	/**
	 * Its history as of its page's last navigation. A page that closed itself is gone before it can be
	 * asked, and ⇧⌘T brings it back from this.
	 */
	committed: History | null
	/**
	 * The URL its page last added to the profile's history, which the page rewriting its address in place
	 * (`history.replaceState`) replaces.
	 */
	visited: string | null
	/**
	 * When it was last on screen (or opened, until it is), in ms since the epoch, for putting it to sleep
	 * and archiving it. Wall-clock time, so the hours the Mac sleeps count towards both.
	 */
	lastShown: number
	/**
	 * A Favorite or Pinned tab restored at launch and not on screen since, which the palette lists after
	 * the tabs that were. Its `lastShown` stays as it was, for sleep and archiving.
	 */
	unseen: boolean
	/**
	 * When it was last on screen, or `null` if it never has been: unlike `lastShown`, opening it in the
	 * background does not count, so the tab "used before" one closed is one that was used.
	 */
	shownAt: number | null
	/**
	 * When its page last said, as it was about to sleep or go to the Archive, that it was in the middle of
	 * something (`Page.inUse`), or `null`: it is not asked again for a while (`REFUSAL_BACKOFF`), or until
	 * it is shown.
	 */
	refusedAt: number | null
	/**
	 * When its page last made sound, or `null` when it has not since it loaded: such a tab is one the
	 * sidebar's media player can show (`now-playing.ts`).
	 */
	heardAt: number | null
	/** What its page last said of its media (`media-page.ts`), or `null` when it has said nothing. */
	media: MediaReport | null
	/** When `media` came, in wall-clock milliseconds: where it says the media was is where it was then. */
	mediaAt: number
	/** What each frame inside its page last said of its media (an embedded player), by the frame's name. */
	readonly frameMedia: Map<string, FrameMedia>
	/** Why its page could not load or went, which the UI draws in its place; `null` while all is well. */
	problem: PageProblem | null
	/**
	 * While its page, just woken, has not drawn yet: the snapshot the UI shows in its place meanwhile
	 * (`snapshots.ts`), or `null` for a tab with none. `null` once the page shows.
	 */
	waking: { readonly snapshot: string | null } | null
	/**
	 * The colour along its page's top edge as last seen (`page-color.ts`), which the top bar is drawn in;
	 * `null` until it has been looked at, and for an edge that is no one colour.
	 */
	color: ThemeColor | null
}

export const urlOf = (open: OpenTab) => {
	const url = live(open)?.url() ?? ""
	return url === "" ? open.url : url
}

/** Resumes a page frozen in place (`Page.freezing`), on a host that freezes pages; does nothing elsewhere. */
export const thaw = (page: Page) => {
	if (Option.isSome(page.freezing)) page.freezing.value.resume()
}

export const isFrozen = (page: Page) => Option.isSome(page.freezing) && page.freezing.value.isFrozen()

/** Resumes the tab's page, if it has one that was frozen. */
export const thawTab = (open: OpenTab | undefined) => {
	if (open?.contents) thaw(open.contents)
}

/** Freezes the tab's page in place, on a host that can. */
export const freezeTab = (open: OpenTab | undefined) => {
	if (open?.contents && Option.isSome(open.contents.freezing)) open.contents.freezing.value.freeze()
}

/** The tab's page while it has one that is not destroyed. */
export const live = (open: OpenTab) =>
	open.contents === null || open.contents.isDestroyed() ? undefined : open.contents

/** Until a woken tab's page commits, its title is still the one it slept with. */
export const titleOf = (open: OpenTab) => {
	const contents = live(open)
	return contents === undefined || contents.url() === "" ? open.title : contents.title()
}

/** The name the tab shows in place of its page's title: only a Favorite or Pinned tab keeps one. */
export const nameOf = (open: OpenTab, zone: TabZone) => (zone === "Today" ? null : open.name)

/** A tab as it sleeps: saved, imported, or opened and not loaded yet. */
export interface SleepingTab {
	readonly url: string
	readonly title?: string | undefined
	readonly favicon?: string | null | undefined
	readonly name?: string | undefined
	/** The page it is pinned to, when it is a Favorite or Pinned tab that was saved or imported with one. */
	readonly pin?: Pin | null | undefined
}

/** The page in Peek, floating over `opener`, the Favorite or Pinned tab whose link opened it. */
export interface PeekPage {
	readonly owner: Profile
	readonly view: View
	readonly opener: TabId
	/** What hears its page's events while it is Peek's. */
	readonly watcher: Fiber.Fiber<void>
}

/**
 * An extension's side panel (`chrome.sidePanel`), open in a profile: its page, docked beside the tabs while
 * the profile is on screen. A profile has at most one open, as a Chrome window does.
 */
export interface OpenSidePanel {
	readonly extension: string
	/** The extension's name and icon (a data URL, or empty), which the panel's header shows. */
	readonly name: string
	readonly icon: string
	readonly view: View
	/** What hears its page's events. */
	readonly watcher: Fiber.Fiber<void>
}

/** A Little Arc: a small window of its own, with a toolbar (the UI's build) over a page. */
export interface LittleArcWindow {
	readonly id: LittleArcId
	readonly owner: Profile
	readonly window: HostWindow
	readonly toolbar: View
	readonly view: View
	favicon: string | null
	/** What its toolbar says for a moment, as the main window's toast does. */
	toast: Toast | null
	/** The wait that takes the toast away again, dropped by a later toast and with the window. */
	toastWait: Fiber.Fiber<void> | undefined
	/** What hears its page's events while the page is the Little Arc's. */
	watcher?: Fiber.Fiber<void>
	/**
	 * While it grows into the main window (Open in Bark), what moves it each frame (`frames`), interrupted as
	 * the window closes.
	 */
	growth?: Fiber.Fiber<void>
	/** When it was last in use (opened, focused, left, or its page went somewhere), in ms since the epoch. */
	lastUsed: number
	/**
	 * When its page last said it was in the middle of something as the archive asked (`Page.inUse`), so it
	 * is not asked again for a while (`REFUSAL_BACKOFF`); and whether it is being asked now.
	 */
	refusedAt?: number
	asking?: boolean
	/** The link it opened, which another profile loads anew (`littleMoveAddress`). */
	readonly opened: string
	/**
	 * The app its link came from, as the host names it, which gets the focus back as it closes
	 * (`HostWindow.giveFocusBack`). `null` for one Bark opened itself, and once the person is in Bark to stay:
	 * another window of Bark's took the keyboard from this one, or its page moves into the main window.
	 */
	source: string | null
	/** Whether its window has had the keyboard yet: only then can another take it from it. */
	focused: boolean
	/** Its "Open in" menu, with what is typed in its search, while it is open. */
	move: { search: string } | null
	/** The menu's own view, over the page, made the first time the menu opens. */
	menu?: View
	/**
	 * The permission prompt's own view, over the whole window, made the first time its page asks; and
	 * whether it is there now, while the page waits on it (`syncLittlePrompts`).
	 */
	prompt?: View
	prompting?: boolean
}

/**
 * The tab's history as it is now: its page's, or the one it sleeps with. A page gone, or not committed
 * yet (it has only Chromium's empty first entry), has the one it last committed.
 */
export const historyOf = (open: OpenTab): History | null => {
	const contents = live(open)
	if (contents === undefined) return open.history ?? open.committed
	if (contents.url() === "") return open.committed
	const history = contents.history()
	return history.entries.length === 0 ? null : history
}

export interface ModWindowPanel {
	readonly window: HostWindow
	readonly owner: Profile
	readonly id: string
	readonly command: string
}
