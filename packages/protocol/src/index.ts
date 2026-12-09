/**
 * What the shell (Electron's main process) and the browser UI (an Effect UI page in its own view) say to
 * each other. The shell owns the tabs and sends the whole `BrowserState` on every change, to the sidebar's
 * view and the command palette's; they send `ShellCommand`s back. Both sides decode what they receive with these Schemas.
 */
import { Schema } from "effect"
import { ActionId } from "./actions.ts"
import { SearchEngine } from "./address.ts"
import { Archive, ArchiveAfter, ArchivedTabId } from "./archive.ts"
import { ThemeMode } from "./color.ts"
import { ProfileIcon, ProfileId } from "./profile.ts"
import { ArcImport, ArcSelection } from "./arc.ts"
import { ChromiumImport, ChromiumSelection } from "./chromium.ts"
import { BoostChange, BoostId } from "./boost.ts"
import { Download, DownloadId } from "./downloads.ts"
import { LittleArc, LittleArcId, LittleArcNavigation, Peek } from "./links.ts"
import { FolderId, PinnedFolder } from "./folders.ts"
import { AddressBarPlace } from "./sidebar.ts"
import { LiveFolder, LiveFolderId } from "./live-folders.ts"
import { MediaAction } from "./media.ts"
import { MenuId, OpenMenu } from "./menu.ts"
import {
	Credentials,
	Overlay,
	PaletteMode,
	PermissionPrompt,
	PermissionSetting,
	PromptAnswer,
	PromptId,
	Rect,
	SignInId,
	SignInPrompt,
	Site,
	SitePermission,
	ZoomDirection,
} from "./site.ts"
import { BrowsingData } from "./browsing-data.ts"
import { FeedbackKind } from "./feedback.ts"
import { Backdrop, Scheme, Theme, ThemeColor, ThemeId, WindowTranslucency } from "./theme.ts"

import { SplitId, SplitSide } from "./split.ts"
import { TabId } from "./tab-id.ts"
import { Toast } from "./toast.ts"
import { UpdateState } from "./updates.ts"

export { TabId }

/**
 * Where a tab sits in the sidebar, as in Arc: `Favorite`s are the icon grid at the top, `Pinned` tabs
 * stay above the divider, and `Today` holds everything else, newest first, until it is cleared.
 */
export const TabZone = Schema.Literals(["Favorite", "Pinned", "Today"])
export type TabZone = typeof TabZone.Type

/**
 * Why a tab shows Bark's own page in its place: its page could not load (Chromium's net error, such as
 * -105 for a name that does not resolve), or its renderer went. The UI draws it, with a way to reload.
 */
export const PageProblem = Schema.TaggedUnion({
	LoadFailed: { code: Schema.Int, description: Schema.String },
	Crashed: {},
})
export type PageProblem = typeof PageProblem.Type

export const Tab = Schema.Struct({
	id: TabId,
	url: Schema.String,
	title: Schema.String,
	zone: TabZone,
	/** The Pinned folder it is in, or `null` at the top of Pinned and outside it (`folders.ts`). */
	folder: Schema.NullOr(FolderId),
	/** Its icon's URL: the site's own, or a `bark-icon:` URL the shell serves an inline icon at. */
	favicon: Schema.NullOr(Schema.String),
	/**
	 * A Favorite's icon's main colour, which its tile's ring is drawn in; `null` for other tabs, and until
	 * the shell has read the icon.
	 */
	tint: Schema.NullOr(ThemeColor),
	/**
	 * The colour along its page's top edge, which the top bar over the page is drawn in so the two read as
	 * one; `null` until the shell has looked, and for a page whose edge is no one colour.
	 */
	color: Schema.NullOr(ThemeColor),
	loading: Schema.Boolean,
	canGoBack: Schema.Boolean,
	canGoForward: Schema.Boolean,
	/** Whether its page is making sound now, muted or not: the sidebar shows a speaker on its row. */
	audible: Schema.Boolean,
	muted: Schema.Boolean,
	/** What went wrong with its page, which the UI shows in the page's place; `null` while all is well. */
	problem: Schema.NullOr(PageProblem),
	/**
	 * Whether its page is loading again (woken from sleep, or after a relaunch) and has not drawn yet: the
	 * UI shows `snapshot` in its place meanwhile, or the theme for a tab with none.
	 */
	waking: Schema.Boolean,
	/**
	 * Whether it has no page now: closed in Favorites or Pinned, asleep after an hour unseen, or not opened
	 * since launch. A Pinned row's close button then removes it from Pinned instead.
	 */
	asleep: Schema.Boolean,
	/** While it wakes, a `bark-snapshot:` URL of what it last looked like, or `null` for none. */
	snapshot: Schema.NullOr(Schema.String),
	/**
	 * Whether its page's host sent a certificate that is not trusted and the user chose Visit Anyway, which
	 * holds for that host until Bark quits: the address bar and the site controls say it is not secure.
	 */
	certificateError: Schema.Boolean,
	/**
	 * The name the user gave it (Rename Tab…), which the sidebar shows in place of its page's title; `null`
	 * for none. Only a Favorite or Pinned tab has one: moved to Today, it goes back to its page's title.
	 */
	name: Schema.NullOr(Schema.String),
})
export type Tab = typeof Tab.Type

/** The longest name a tab can be given; a longer one is cut there. */
export const TAB_NAME_MAX = 120

/**
 * What the player at the sidebar's foot shows, as in Arc: the media of a tab other than the one on
 * screen that is playing, or was until it was paused (`media.ts`).
 */
export const NowPlaying = Schema.Struct({
	tabId: TabId,
	/** The Media Session's title, or the tab's title when the page sets none. */
	title: Schema.String,
	/** The Media Session's artist, or `""`. */
	artist: Schema.String,
	/** The page's host, as the player names the site. */
	site: Schema.String,
	/** The Media Session's artwork, else the tab's icon, else `null`. */
	artwork: Schema.NullOr(Schema.String),
	playing: Schema.Boolean,
	muted: Schema.Boolean,
	canPrevious: Schema.Boolean,
	canNext: Schema.Boolean,
})
export type NowPlaying = typeof NowPlaying.Type

export const Extension = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	version: Schema.String,
	/** Whether its button also shows in the address bar; every extension is in the site controls. */
	pinned: Schema.Boolean,
})
export type Extension = typeof Extension.Type

/**
 * An extension being installed from Settings, by its Chrome Web Store id: while it downloads and the
 * person is asked to add it, and what went wrong if it could not be. Once it is in, it is one of
 * `BrowserState.extensions` and this is `null`; cancelled, it is `null` too.
 */
export const ExtensionInstall = Schema.TaggedUnion({
	Installing: { id: Schema.String },
	Failed: { id: Schema.String, message: Schema.String },
})
export type ExtensionInstall = typeof ExtensionInstall.Type

/** A Chrome Web Store id: 32 letters from a to p. */
const EXTENSION_ID = /(?:^|[/=])([a-p]{32})(?:$|[/?#&])/

/**
 * The Chrome Web Store id in what was pasted: the id itself, or the address of its page in the store
 * (`https://chromewebstore.google.com/detail/name/<id>`). `null` when there is none.
 */
export const extensionIdOf = (input: string): string | null =>
	EXTENSION_ID.exec(input.trim().toLowerCase())?.[1] ?? null

/** A profile as the sidebar draws it: its pane of tabs, swiped to, and its dot in the bottom bar. */
export const Profile = Schema.Struct({
	id: ProfileId,
	name: Schema.String,
	/** The theme the window shows while it is the active profile, one of `BrowserState.themes`. */
	themeId: ThemeId,
	icon: ProfileIcon,
	/**
	 * Its tabs in the sidebar's order: Favorites, then Pinned, then Today, for the profiles beside the
	 * active one, which a swipe brings into view. Empty for the rest, and for the active one, whose tabs
	 * are `BrowserState.tabs`.
	 */
	tabs: Schema.Array(Tab),
	/** The tab it shows when it is the active profile again. */
	activeTabId: Schema.NullOr(TabId),
	/**
	 * Whether it is the Private profile (⇧⌘N): in the Private theme, keeping nothing on disk, and gone with
	 * everything it held when it is closed or Bark quits.
	 */
	private: Schema.Boolean,
})
export type Profile = typeof Profile.Type
export const GroupId = Schema.String.pipe(Schema.brand("GroupId"))
export type GroupId = typeof GroupId.Type

export const GroupColor = Schema.Literals([
	"Gray",
	"Blue",
	"Purple",
	"Pink",
	"Red",
	"Orange",
	"Yellow",
	"Green",
	"Cyan",
])
export type GroupColor = typeof GroupColor.Type

/**
 * Today tabs kept together under a name and a colour, as an agent groups the tabs of one task. The
 * sidebar draws its tabs as one block, collapsed to its header when `collapsed`.
 */
export const TabGroup = Schema.Struct({
	id: GroupId,
	name: Schema.String,
	color: GroupColor,
	collapsed: Schema.Boolean,
	/** Its tabs, in the sidebar's order. */
	tabs: Schema.Array(TabId),
})
export type TabGroup = typeof TabGroup.Type

/**
 * Tabs shown side by side in Split View (`split.ts`), left to right, with each one's share of the width
 * the panes have between them (the page's less the gaps), adding up to 1. Its tabs are one profile's, in
 * one zone (Pinned or Today, never Favorites), next to each other in the sidebar, which draws them as one
 * row where the first of them is.
 */
export const Split = Schema.Struct({
	id: SplitId,
	tabs: Schema.Array(TabId),
	sizes: Schema.Array(Schema.Finite),
})
export type Split = typeof Split.Type

/** The split the tab is in, if it is in one. */
export const splitOf = (splits: ReadonlyArray<Split>, tab: TabId | null): Split | undefined =>
	tab === null ? undefined : splits.find((split) => split.tabs.includes(tab))

/**
 * Agents driving the browser through its control socket (`@bark/control`): whether the socket is open,
 * how many are connected, and the tabs they have acted on, which the sidebar marks.
 */
export const AgentState = Schema.Struct({
	enabled: Schema.Boolean,
	clients: Schema.Int,
	driving: Schema.Array(TabId),
})
export type AgentState = typeof AgentState.Type

/** Who draws the window's buttons (`BrowserState.windowButtons`). */
export const WindowButtons = Schema.Literals(["System", "FullScreen", "Windows", "Hidden"])
export type WindowButtons = typeof WindowButtons.Type

/**
 * Whether Bark draws the window's buttons itself, off macOS, shown or not: there, and not under macOS's
 * traffic lights, Settings ▸ General offers to hide them, and shortcuts read Ctrl rather than ⌘.
 */
export const drawsOwnButtons = (buttons: WindowButtons): boolean =>
	buttons === "Windows" || buttons === "Hidden"

/**
 * Bark's icon in the macOS Dock (Settings ▸ Appearance ▸ App icon): its own, or one of the alternates drawn
 * after Arc's. Each is an Icon Composer document in `assets/brand`, rendered by the shell's build.
 */
export const AppIcon = Schema.Literals([
	"Default",
	"Gold",
	"GoldOnyx",
	"Chrome",
	"ChromeOnyx",
	"RoseGold",
	"Pearl",
	"Holo",
	"Obsidian",
	"Glass",
	"Midnight",
	"Ember",
	"Forest",
])
export type AppIcon = typeof AppIcon.Type

/** The app icons in the order Settings shows them, with their names. */
export const APP_ICONS: ReadonlyArray<{ readonly id: AppIcon; readonly name: string }> = [
	{ id: "Default", name: "Bark" },
	{ id: "Gold", name: "Gold" },
	{ id: "GoldOnyx", name: "Gold Onyx" },
	{ id: "Chrome", name: "Chrome" },
	{ id: "ChromeOnyx", name: "Chrome Onyx" },
	{ id: "RoseGold", name: "Rose Gold" },
	{ id: "Pearl", name: "Pearl" },
	{ id: "Holo", name: "Holo" },
	{ id: "Obsidian", name: "Obsidian" },
	{ id: "Glass", name: "Glass" },
	{ id: "Midnight", name: "Midnight" },
	{ id: "Ember", name: "Ember" },
	{ id: "Forest", name: "Forest" },
]

/**
 * How Bark becomes the default browser. `Direct`: it asks and the system switches, macOS after asking the
 * user to confirm. `Settings`: Windows lets no app make itself the default, so Bark opens Settings ▸
 * Default apps at its own page, where the user picks it for web links.
 */
export const DefaultBrowserRoute = Schema.Literals(["Direct", "Settings"])
export type DefaultBrowserRoute = typeof DefaultBrowserRoute.Type

export const BrowserState = Schema.Struct({
	/** Every profile, in the order they sit side by side in the sidebar. */
	profiles: Schema.Array(Profile),
	/** The profile on screen; `tabs`, `activeTabId`, `extensions` and `site` are all its. */
	activeProfileId: ProfileId,
	tabs: Schema.Array(Tab),
	activeTabId: Schema.NullOr(TabId),
	extensions: Schema.Array(Extension),
	/** The extension Settings is installing, or the last one it could not, or `null`. */
	extensionInstall: Schema.NullOr(ExtensionInstall),
	/** Whether the sidebar shows; when it is hidden (Cmd+S) the active tab takes the whole window. */
	sidebarVisible: Schema.Boolean,
	/** The sidebar's width in CSS pixels, between `SIDEBAR_MIN_WIDTH` and `SIDEBAR_MAX_WIDTH`. */
	sidebarWidth: Schema.Int,
	/** Where navigation and the address are: the sidebar's top, as Arc's, or a bar on the page, as Dia's. */
	addressBar: AddressBarPlace,
	/** What floats over the page: the command palette or the site controls, or `null` for neither. */
	overlay: Schema.NullOr(Overlay),
	/** The active tab's site, for the site controls, or `null` when no tab is open. */
	site: Schema.NullOr(Site),
	/**
	 * The active tab's first permission request waiting for an answer, or `null`. The shell opens the
	 * `PermissionPrompt` overlay for it when nothing else is over the page.
	 */
	prompt: Schema.NullOr(PermissionPrompt),
	/**
	 * The shown tab's first request to sign in waiting for an answer, or `null`. The shell opens the
	 * `SignIn` overlay for it, before any permission prompt: the page shows nothing until it is answered.
	 */
	signIn: Schema.NullOr(SignInPrompt),
	/** The active profile's `Electron.Session` partition, for `<browser-action-list>`. */
	partition: Schema.String,
	/** Every theme to choose from: the presets, then the user's own and those imported from Arc. */
	themes: Schema.Array(Theme),
	/** The theme the window shows: the active profile's, one of `themes`. */
	themeId: ThemeId,
	/** The system's appearance, which picks an `Adaptive` theme's backdrop. */
	appearance: Scheme,
	/** How far the import from Arc is while its sheet is open, or `null` while it is not. */
	arcImport: Schema.NullOr(ArcImport),
	/**
	 * How far the import from Chrome and its kind (`chromium.ts`) is while its sheet or the onboarding is
	 * open, or `null` while neither is.
	 */
	chromiumImport: Schema.NullOr(ChromiumImport),
	/** What was downloaded, newest first: the bucket at the sidebar's foot. */
	downloads: Schema.Array(Download),
	/** Every tab group of every profile; a group only has tabs of one profile. */
	groups: Schema.Array(TabGroup),
	/** Every profile's live folders (`live-folders.ts`), drawn above its Pinned tabs. */
	liveFolders: Schema.Array(LiveFolder),
	/** The active profile's Archive (`archive.ts`). */
	archive: Archive,
	/** How many of the active profile's closed tabs ⇧⌘T can bring back (`ReopenClosedTab`). */
	closedTabs: Schema.Int,
	/** Every profile's Pinned folders, each before what it holds (`folders.ts`). */
	folders: Schema.Array(PinnedFolder),
	/** The folder whose name the sidebar is editing: a new one, or one chosen to rename. */
	renamingFolder: Schema.NullOr(FolderId),
	/** The Favorite or Pinned tab whose name the sidebar is editing (Rename Tab…), or `null`. */
	renamingTab: Schema.NullOr(TabId),
	/**
	 * Every profile's splits. The active tab's split, if it is in one, is what the page shows, and the
	 * active tab is its focused pane.
	 */
	splits: Schema.Array(Split),
	agent: AgentState,
	/**
	 * The sidebar's media players, front first: each tab off screen with media playing or paused, stacked
	 * when there are several. Empty while there are none.
	 */
	nowPlaying: Schema.Array(NowPlaying),
	/** The page in Peek while `overlay` is `Peek`, or `null`. */
	peek: Schema.NullOr(Peek),
	/** The browser's own menu that is open (`menu.ts`), drawn in the overlay's view, or `null`. */
	menu: Schema.NullOr(OpenMenu),
	/** The open Little Arc windows, each with a toolbar that draws its own from this. */
	littleArcs: Schema.Array(LittleArc),
	/** Whether Bark is the system's default browser, which Make Default Browser offers to change. */
	defaultBrowser: Schema.Boolean,
	/** How Make Default Browser goes on this system: see `DefaultBrowserRoute`. */
	defaultBrowserRoute: DefaultBrowserRoute,
	/** Bark's version and how its update is going (`updates.ts`). */
	update: UpdateState,
	/**
	 * Whether the user lets Bark send anonymous usage events (`telemetry.ts` in the shell). Never before they
	 * have chosen (`usageAsked`).
	 */
	usageSharing: Schema.Boolean,
	/** Whether the user has chosen whether to share usage, on the onboarding's welcome or in Settings. */
	usageAsked: Schema.Boolean,
	/**
	 * The toast over the bottom of the page, or `null`. It is only set while the overlay's view is fitted
	 * to it (`toastBounds` in the shell), so an overlay that covers the window takes its place.
	 */
	toast: Schema.NullOr(Toast),
	/**
	 * Who draws the window's buttons. `System`: the system, as macOS's traffic lights. `FullScreen`: in
	 * macOS full screen the system's own only show with the menu bar, so the sidebar puts close, minimize
	 * and zoom where they were. `Windows`: off macOS the sidebar's top row draws minimize, maximize and
	 * close, where the traffic lights would be, rather than the system's over the page's top right.
	 * `Hidden`: off macOS, the user turned them off (Settings ▸ General ▸ Show window buttons), as a tiling
	 * window manager's keys move, resize and close the window; nothing is drawn in their place.
	 */
	windowButtons: WindowButtons,
	/** How solid the window's backdrop is, from `MIN_WINDOW_OPACITY` to 1 (Settings ▸ Appearance). */
	windowOpacity: Schema.Finite,
	/** Whether a backdrop less than solid shows the desktop through it yet. */
	windowTranslucency: WindowTranslucency,
	/** Whether ⌘Q asks before Bark quits (Settings ▸ General), as Arc and Dia do. */
	confirmQuit: Schema.Boolean,
	/** Where the address field searches what is not an address (Settings ▸ General). */
	searchEngine: SearchEngine,
	/** Bark's icon in the Dock, on macOS (Settings ▸ Appearance). */
	appIcon: AppIcon,
})
export type BrowserState = typeof BrowserState.Type

/** How the command palette is open, or `null` while it is not. */
export const paletteModeOf = (state: BrowserState): PaletteMode | null =>
	state.overlay?._tag === "Palette" ? state.overlay.mode : null

/**
 * The window's buttons the sidebar draws: close, minimize and zoom, which leaves full screen on macOS and
 * maximizes or restores the window elsewhere.
 */
export const WindowButton = Schema.Literals(["Close", "Minimize", "Zoom"])
export type WindowButton = typeof WindowButton.Type

/**
 * The app menu's menus, in its order, as the unified top bar shows them off macOS, where the system draws
 * no menu bar: macOS's own menu bar, less the Bark menu, whose items are in File and Help there.
 */
export const APP_MENUS = [
	"File",
	"Edit",
	"View",
	"Profiles",
	"Tabs",
	"Archive",
	"Extensions",
	"Window",
	"Help",
] as const
export const AppMenu = Schema.Literals(APP_MENUS)
export type AppMenu = typeof AppMenu.Type

/** The trackpad's haptic patterns, as macOS names them: a snap into place, a step, or a plain tap. */
export const HapticPattern = Schema.Literals(["Alignment", "LevelChange", "Generic"])
export type HapticPattern = typeof HapticPattern.Type

export const ShellCommand = Schema.TaggedUnion({
	OpenTab: { input: Schema.String },
	/** Selects the tab, and its profile when that is not the active one. */
	SelectTab: { id: TabId },
	CloseTab: { id: TabId },
	/** Takes the tab away for good, a Favorite or Pinned one too, as Arc's minus on a closed Pinned tab does. */
	RemoveTab: { id: TabId },
	/** Loads the tab's page again: Try Again on a page that could not load, or Reload on one that crashed. */
	ReloadTab: { id: TabId },
	NavigateTab: { id: TabId, input: Schema.String },
	/** Puts the tab in `zone` before the tab now at `index` in it, or at its end. */
	MoveTab: { id: TabId, zone: TabZone, index: Schema.Int },
	/**
	 * Pins the tab, or moves it within Pinned, into `folder` (the top for `null`) before the child now at
	 * `index` there, tabs and folders counted together and the tab itself not counted.
	 */
	MovePinnedTab: { id: TabId, folder: Schema.NullOr(FolderId), index: Schema.Int },
	/** Moves the folder, with what it holds, as `MovePinnedTab` moves a tab. Never into itself. */
	MoveFolder: { id: FolderId, parent: Schema.NullOr(FolderId), index: Schema.Int },
	/**
	 * Makes a folder where the Pinned tab `at` is, holding it and then `add`, as dropping one tab on
	 * another does in Arc. The sidebar then edits its name.
	 */
	CreateFolder: { at: TabId, add: TabId },
	/** Shows only the folder's header, or what it holds again. */
	ToggleFolderCollapsed: { id: FolderId },
	/** Names the folder and stops editing its name; a name that is only spaces leaves it as it was. */
	RenameFolder: { id: FolderId, name: Schema.String },
	/** Opens the folder's menu (rename, new folder in it, remove) at `x`, `y`, where it was right-clicked. */
	ShowFolderMenu: { id: FolderId, x: Schema.Int, y: Schema.Int },
	/** Starts editing the folder's name in the sidebar, as Rename Folder… in its menu does. */
	EditFolderName: { id: FolderId },
	/**
	 * Gives the Favorite or Pinned tab a name, shown in place of its page's title, and stops editing it. A
	 * name that is only spaces takes the given one away again.
	 */
	RenameTab: { id: TabId, name: Schema.String },
	/** Starts editing the Favorite or Pinned tab's name in the sidebar, as Rename Tab… in its menu does. */
	EditTabName: { id: TabId },
	/** Runs one of the browser's actions (`actions.ts`), on the active tab when it needs one. */
	RunAction: { id: ActionId },
	OpenPalette: { mode: PaletteMode },
	/** Opens the site controls under the button at `anchor`, or closes them when they are open. */
	OpenSiteControls: { anchor: Rect },
	/**
	 * Searches the active tab for `text` while the find bar is open, and selects the match after the
	 * selected one (`forward`) or before it. The same text again steps to the next match; new text starts
	 * a new search. Empty text clears the highlights.
	 */
	FindInPage: { text: Schema.String, forward: Schema.Boolean },
	/** Closes the palette or the site controls. The page has the keyboard again while they animate away. */
	CloseOverlay: {},
	/**
	 * The overlay's view has finished animating the closed overlay away, so the shell can take the view
	 * off the page. Until then the view stays over the page, showing the exit.
	 */
	FinishedOverlayExit: {},
	/**
	 * The intro's cover is drawn and its animation has begun. At launch the window waits for this to
	 * show, so the browser is not seen before the cover is over it.
	 */
	StartedIntro: {},
	/** Opens the macOS share sheet for the active tab's URL at `x`, `y` in the window. */
	ShareSite: { x: Schema.Int, y: Schema.Int },
	/** Copies a picture of the active tab to the clipboard and saves it to Downloads. */
	CaptureSite: {},
	/**
	 * Sends what the feedback sheet holds (`feedback.ts`). A bug report takes a picture of the active tab
	 * when `screenshot` is ticked, and says what Bark runs on when `diagnostics` is; an idea has neither.
	 */
	SubmitFeedback: {
		kind: FeedbackKind,
		title: Schema.String,
		details: Schema.String,
		screenshot: Schema.Boolean,
		diagnostics: Schema.Boolean,
	},
	/** Allows, blocks or forgets `permission` for the active tab's origin. */
	SetSitePermission: { permission: SitePermission, setting: PermissionSetting },
	/** Answers the permission prompt `id`; the shell drops an answer to a request that is gone. */
	AnswerPermissionPrompt: { id: PromptId, answer: PromptAnswer },
	/** Answers the sign-in request `id` with what was typed, or cancels it with `null`. */
	AnswerSignIn: { id: SignInId, credentials: Schema.NullOr(Credentials) },
	ToggleSiteMuted: {},
	/** Mutes the tab, or lets it be heard again: its row's speaker, and the media player's. */
	ToggleTabMuted: { id: TabId },
	/** One of the media player's buttons, for the tab it shows. */
	ControlMedia: { id: TabId, action: MediaAction },
	/** The media player's close button: pauses the tab's media and hides the player until it plays again. */
	DismissMedia: { id: TabId },
	ZoomSite: { direction: ZoomDirection },
	/** Makes a boost for the active tab's site, which changes nothing until it is edited. */
	CreateBoost: {},
	/**
	 * Changes the fields `change` gives of the boost, on the boost as the shell has it now, so a change
	 * made meanwhile elsewhere is kept. The pages of its site change at once.
	 */
	ChangeBoost: { id: BoostId, change: BoostChange },
	DeleteBoost: { id: BoostId },
	/**
	 * Closes the site controls and lets the user pick elements on the active tab to hide for good, one
	 * after another until Escape. The first zap on a site without a boost makes one.
	 */
	ZapElements: {},
	/** Shows the extension's button in the address bar, or takes it out. */
	ToggleExtensionPinned: { id: Schema.String },
	/** Installs the extension with this Chrome Web Store id in the active profile (`extensionInstall`). */
	InstallExtension: { id: Schema.String },
	/** Removes the extension from the active profile. */
	UninstallExtension: { id: Schema.String },
	/** The user pressed the sidebar's edge; `EndSidebarResize` follows when they let go. */
	BeginSidebarResize: {},
	/** The sidebar's edge moved to `width`; the shell clamps it. */
	ResizeSidebar: { width: Schema.Int },
	EndSidebarResize: {},
	/** Makes the profile the active one: the sidebar swiped or its dot was clicked. */
	SelectProfile: { id: ProfileId },
	/** Opens the profile's native menu (icon, colour, delete) at `x`, `y`, where it was right-clicked. */
	ShowProfileMenu: { id: ProfileId, x: Schema.Int, y: Schema.Int },
	/** Opens the profile's name and icon editor by `x`, `y`: its icon, or its name at the top of its pane. */
	EditProfile: { id: ProfileId, x: Schema.Int, y: Schema.Int },
	/** Renames the profile; a name that is only spaces leaves it as it was. */
	RenameProfile: { id: ProfileId, name: Schema.String },
	/** Gives the profile `icon`; the profile editor stays open to try another. */
	SetProfileIcon: { id: ProfileId, icon: ProfileIcon },
	/**
	 * Opens the bottom bar's plus menu (new tab, new profile, theme, import) above the plus at `anchor`,
	 * or closes it when it is open. An action run from it closes it.
	 */
	ShowNewMenu: { anchor: Rect },
	/** Opens the tab's menu at `x`, `y`, where it was right-clicked. */
	ShowTabMenu: { id: TabId, x: Schema.Int, y: Schema.Int },
	/** Opens the rest of the active tab's site controls (site data, actual size) as a menu at `x`, `y`. */
	ShowSiteMenu: { x: Schema.Int, y: Schema.Int },
	SelectTheme: { id: ThemeId },
	/**
	 * Replaces the backdrop the active theme shows in the current appearance. A preset is never changed:
	 * the shell saves an edited copy and makes it the active theme, so the next edit goes to the copy.
	 */
	EditTheme: { backdrop: Backdrop },
	/** Taps the trackpad, as the theme editor's dials do at each step they turn past. */
	PlayHaptic: { pattern: HapticPattern },
	/** Makes the active theme always light, always dark, or follow the system (`Auto`). */
	SetThemeMode: { mode: ThemeMode },
	DeleteTheme: { id: ThemeId },
	/** Opens the sheet that imports from Arc, which starts reading Arc's sidebar. */
	OpenArcImport: {},
	/** Brings what the user chose over from Arc: the sheet then shows `ArcImport.Done`. */
	ImportFromArc: { selection: ArcSelection },
	/** Opens the sheet that imports from Chrome and its kind, which starts looking for them. */
	OpenChromiumImport: {},
	/** Brings the chosen profile's bookmarks and history over: the sheet then shows `ChromiumImport.Done`. */
	ImportFromChromium: { selection: ChromiumSelection },
	/**
	 * Peeks at the downloads (`expanded: false`) or shows them all. Asked to show them all while they
	 * already are, it closes them. A peek never takes the keyboard from the page.
	 */
	OpenDownloads: { anchor: Schema.NullOr(Rect), expanded: Schema.Boolean },
	/** Opens the downloaded file in its app, and closes the downloads. */
	OpenDownload: { id: DownloadId },
	/** Shows the downloaded file in the Finder. */
	RevealDownload: { id: DownloadId },
	CancelDownload: { id: DownloadId },
	/** Downloads a cancelled or interrupted download again, in the profile it came in, in its place. */
	RetryDownload: { id: DownloadId },
	/** Starts dragging the downloaded file out of the window, to the Finder or another app. */
	DragDownload: { id: DownloadId },
	/** Opens the download's native context menu at the pointer. */
	ShowDownloadMenu: { id: DownloadId },
	OpenDownloadsFolder: {},
	/** Disconnects every agent driving the browser; agent control stays on for the next one. */
	StopAgents: {},
	/** Shows only the group's header, or its tabs again. */
	ToggleGroupCollapsed: { id: GroupId },
	/** Closes every tab in the group, and with them the group. */
	CloseGroup: { id: GroupId },
	/** Shows only the live folder's header, or its items again. */
	ToggleLiveFolderCollapsed: { id: LiveFolderId },
	/** Opens one of the live folder's items: the tab already on it, or a new one. */
	OpenLiveFolderItem: { id: LiveFolderId, url: Schema.String },
	/** The folder's key: looks for a GitHub sign-in again, and says how to sign in when there is none. */
	ConnectLiveFolder: { id: LiveFolderId },
	/** Opens the live folder's menu (refresh, remove) at `x`, `y`, where it was right-clicked. */
	ShowLiveFolderMenu: { id: LiveFolderId, x: Schema.Int, y: Schema.Int },
	/** Runs the item `item` of the open menu `menu` (`BrowserState.menu`), which closes it. */
	ChooseMenuItem: { menu: MenuId, item: Schema.Int },
	/** Closes the open menu `menu` without choosing: Escape, a press outside it, or the window losing focus. */
	DismissMenu: { menu: MenuId },
	/** Opens the archived tab again as a Today tab, selected, and takes it out of the Archive. */
	RestoreArchivedTab: { id: ArchivedTabId },
	/** Takes the tab out of the Archive for good. */
	ForgetArchivedTab: { id: ArchivedTabId },
	/** Sets how long the active profile's Today tabs may go unseen before they are archived. */
	SetArchiveAfter: { after: ArchiveAfter },
	/** Keeps the page in Peek as a Today tab, selected, and closes Peek. */
	OpenPeekInTab: {},
	/** Goes back, forward or reloads in a Little Arc window. */
	NavigateLittleArc: { id: LittleArcId, navigation: LittleArcNavigation },
	CopyLittleArcUrl: { id: LittleArcId },
	/** Moves a Little Arc's page into the main window as a Today tab, selected, and closes the Little Arc. */
	OpenLittleArcInWindow: { id: LittleArcId },
	/**
	 * A tab started being dragged in the sidebar: while it is, the page takes it at its edges to show it
	 * in Split View beside what is there (`Overlay.SplitDrop`).
	 */
	BeganTabDrag: { id: TabId },
	/** The drag ended, dropped or not; the page's edges stop taking it. */
	EndedTabDrag: {},
	/**
	 * Shows the tab in Split View with the active tab, at the page's `side`: joining the active tab's split,
	 * or making one with it. The tab leaves any split it was in, and is focused.
	 */
	SplitWithTab: { id: TabId, side: SplitSide },
	/** Opens the typed address or search in a new tab at the right of the active tab's split, or a new split. */
	SplitWithNewTab: { input: Schema.String },
	/** Gives the split's panes these shares of its width; the shell scales them to add up to 1. */
	ResizeSplit: { id: SplitId, sizes: Schema.Array(Schema.Finite) },
	/** One of the window's buttons the sidebar draws in full screen was pressed. */
	PressWindowButton: { button: WindowButton },
	/**
	 * Off macOS, opens the app menu's `menu` from the unified top bar, or every menu (each as a submenu)
	 * when `menu` is `null`, with its top left at `x`, `y` in the window.
	 */
	ShowAppMenu: { menu: Schema.NullOr(AppMenu), x: Schema.Int, y: Schema.Int },
	/**
	 * The user's choice to share anonymous usage or not, on the onboarding's welcome or in Settings ▸
	 * Privacy. Nothing is sent before the first one.
	 */
	SetUsageSharing: { enabled: Schema.Boolean },
	/** Opens the privacy policy (`PRIVACY_URL`) in a Little Arc, over whatever is in front. */
	ShowPrivacyPolicy: {},
	/** Moves navigation and the address to `place` (`Unified` is ignored on macOS). */
	SetAddressBar: { place: AddressBarPlace },
	/** Makes the window's backdrop this solid; the shell clamps it (`clampWindowOpacity`). */
	SetWindowOpacity: { opacity: Schema.Finite },
	/** Whether ⌘Q asks before Bark quits. */
	SetConfirmQuit: { confirm: Schema.Boolean },
	/** Off macOS, whether the sidebar draws the window's minimize, maximize and close. */
	SetWindowButtonsShown: { shown: Schema.Boolean },
	/** Searches with `engine` from now on; a `Custom` one that is not a search template is ignored. */
	SetSearchEngine: { engine: SearchEngine },
	/** On macOS, shows `icon` in the Dock from now on, and at every launch. */
	SetAppIcon: { icon: AppIcon },
	/**
	 * Forgets what the active profile kept of browsing, as Settings ▸ Privacy chose it and confirmed: the
	 * history and downloads list from `range`, and cookies with site data, and the cache, entirely.
	 */
	ClearBrowsingData: { data: BrowsingData },
})
export type ShellCommand = typeof ShellCommand.Type

export {
	DEFAULT_SEARCH_ENGINE,
	isSearchTemplate,
	resolveInput,
	SEARCH_ENGINES,
	SearchEngine,
	type SearchEngineName,
	searchEngineLabel,
	searchUrl,
} from "./address.ts"
export {
	BrowsingData,
	CLEAR_RANGES,
	ClearRange,
	clearRangeLabel,
	clearedSince,
	DEFAULT_BROWSING_DATA,
	forgetHistorySince,
} from "./browsing-data.ts"
export {
	ACTIONS,
	type Action,
	actionAvailable,
	ActionId,
	actionOf,
	actionTitle,
	privateOnScreen,
} from "./actions.ts"
export {
	Archive,
	ARCHIVE_AFTER,
	ArchiveAfter,
	archiveAfterLabel,
	archiveAfterMs,
	ArchivedTab,
	ArchivedTabId,
	ArchiveReason,
	DEFAULT_ARCHIVE_AFTER,
} from "./archive.ts"
export {
	ArcCookies,
	ArcExtension,
	ArcFolder,
	ArcImport,
	ArcImportStep,
	ArcItem,
	ArcLibrary,
	ArcSelection,
	ArcSpace,
} from "./arc.ts"
export {
	BOOST_COLORS,
	BOOST_FONTS,
	BOOST_TINTS,
	Boost,
	BoostChange,
	changedBoost,
	BoostColors,
	boostFor,
	BoostFont,
	boostHostOf,
	BoostId,
	BoostTint,
	emptyBoost,
	isBoostableHost,
} from "./boost.ts"
export {
	ChromiumBrowser,
	ChromiumImport,
	ChromiumImportStep,
	ChromiumProfile,
	ChromiumSelection,
	importFolderName,
} from "./chromium.ts"
export { Channel } from "./channels.ts"
export { MenuEntry, MenuId, OpenMenu } from "./menu.ts"
export { Toast, ToastKind } from "./toast.ts"
export {
	FeedbackDiagnostics,
	FeedbackFiled,
	FeedbackKind,
	FeedbackReport,
	MAX_FEEDBACK_DETAILS,
	MAX_FEEDBACK_SCREENSHOT,
	MAX_FEEDBACK_TITLE,
} from "./feedback.ts"
export { UpdateState, UpdateStatus, updateShown } from "./updates.ts"
export { MediaAction, MediaReport } from "./media.ts"
export {
	LITTLE_ARC_TOOLBAR_HEIGHT,
	LittleArc,
	LittleArcId,
	LittleArcNavigation,
	Peek,
	PEEK_HEADER_HEIGHT,
} from "./links.ts"
export {
	describeVisit,
	History,
	HistoryEntry,
	isRemembered,
	MAX_HISTORY,
	mergeHistory,
	recordVisit,
} from "./history.ts"
export { FOLDER_NAME_MAX, FolderId, NEW_FOLDER_NAME, PinnedFolder } from "./folders.ts"
export {
	clearedToday,
	dragDivider,
	evenSizes,
	MAX_SPLIT_TABS,
	MIN_PANE_WIDTH,
	normalSizes,
	paneSpans,
	type Span,
	SPLIT_GAP,
	SplitId,
	SplitSide,
	withoutPane,
} from "./split.ts"
export {
	isItemTab,
	LiveFolder,
	LiveFolderId,
	LiveFolderItem,
	liveFolderName,
	LiveFolderSource,
	LiveFolderStatus,
	PullRequestRole,
} from "./live-folders.ts"
export {
	canRetry,
	Download,
	DownloadId,
	downloadProgress,
	DownloadState,
	isActive,
	THUMBNAIL_SCHEME,
	thumbnailUrl,
} from "./downloads.ts"
export {
	backdropFor,
	type Hsl,
	lightnessFor,
	SCHEME_LIGHTNESS,
	hexOf,
	hexOfHsl,
	hslOfHex,
	modeOf,
	rgbOf,
	ThemeMode,
	withEditedBackdrop,
	withMode,
} from "./color.ts"
export {
	Backdrop,
	backdropOf,
	clampWindowOpacity,
	DEFAULT_THEME,
	DEFAULT_THEME_ID,
	MAX_THEME_COLORS,
	MIN_WINDOW_OPACITY,
	pickableThemes,
	PRESET_THEMES,
	PRIVATE_THEME,
	PRIVATE_THEME_ID,
	Scheme,
	Theme,
	ThemeColor,
	ThemeId,
	ThemeLook,
	ThemeOrigin,
	WindowTranslucency,
} from "./theme.ts"
export {
	DEFAULT_PROFILE_ID,
	nextProfileIcon,
	nextProfileName,
	nextProfileTheme,
	PROFILE_EMOJI,
	PROFILE_GLYPHS,
	ProfileGlyph,
	ProfileIcon,
	ProfileId,
	profileStep,
} from "./profile.ts"
export {
	AppLink,
	Credentials,
	securityOf,
	SettingsSection,
	settingsPageOf,
	SiteSecurity,
	nextPermissionSetting,
	Overlay,
	PaletteMode,
	PermissionPrompt,
	PermissionSetting,
	PromptAnswer,
	PromptId,
	promptWish,
	Rect,
	SignInId,
	SignInPrompt,
	Site,
	SITE_PERMISSIONS,
	SitePermission,
	SitePermissions,
	ZOOM_MAX,
	ZOOM_MIN,
	ZoomDirection,
	zoomed,
} from "./site.ts"
export {
	clampSidebarWidth,
	CONTENT_INSET,
	TOP_BAR_HEIGHT,
	UNIFIED_BAR_HEIGHT,
	AddressBarPlace,
	nextAddressBar,
	normalizeAddressBar,
	pageTopOf,
	SIDEBAR_ANIMATION_MS,
	SIDEBAR_MAX_WIDTH,
	SIDEBAR_MIN_WIDTH,
	SIDEBAR_WIDTH,
} from "./sidebar.ts"

/** What Bark shares and keeps, on its site; the onboarding's welcome and Settings ▸ Privacy link to it. */
export const PRIVACY_URL = "https://barkbrowser.com/privacy"
