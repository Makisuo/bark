/**
 * The browser: one window holding the UI's view (full size, under everything), the active tab's view
 * (right of the sidebar), or the panes of its split side by side there (Split View), and, while one is
 * open, the overlay's view over both: the command palette, the site controls, or only around the find bar.
 * Each profile has a persistent session of its own, where its tabs live and Chrome extensions and the
 * Chrome Web Store are installed, and its own tabs, which stay open while another profile is on screen.
 * The UI's two views get the whole `BrowserState`, at most once a frame, and send back `ShellCommand`s.
 *
 * A tab has a page (a `WebContentsView`) only once it is needed, as in Arc: the saved Favorites and Pinned
 * tabs come back asleep, as their URL, title and icon, and each wakes when it is first selected. A tab
 * left unseen for an hour goes back to sleep, keeping its history, and a Today tab left unseen for longer
 * (12 hours by default, per profile) goes to the profile's Archive (`archive.ts`).
 */
import {
	actionAvailable,
	type ArchiveAfter,
	type ArchivedTabId,
	type ArchiveReason,
	ArcImport,
	type Boost,
	type BoostChange,
	boostFor,
	changedBoost,
	boostHostOf,
	BoostId,
	emptyBoost,
	type ArcItem,
	type ArcLibrary,
	type ArcImportStep,
	type ArcSelection,
	type ActionId,
	type AgentState,
	FolderId,
	type GroupColor,
	GroupId,
	isItemTab,
	FOLDER_NAME_MAX,
	NEW_FOLDER_NAME,
	type LiveFolder,
	LiveFolderId,
	liveFolderName,
	type LiveFolderSource,
	type MediaAction,
	MediaReport,
	type NowPlaying,
	type LittleArc,
	LITTLE_ARC_TOOLBAR_HEIGHT,
	LittleArcId,
	type LittleArcNavigation,
	type Peek,
	type TabGroup,
	type BrowserState,
	Channel,
	Overlay,
	type PaletteMode,
	type PermissionPrompt,
	PageProblem,
	type PromptAnswer,
	type PromptId,
	type SignInPrompt,
	nextProfileIcon,
	nextProfileName,
	nextProfileTheme,
	type PermissionSetting,
	type ProfileIcon,
	ProfileId,
	profileStep,
	type Rect,
	resolveInput,
	type Site,
	type SitePermission,
	type ZoomDirection,
	zoomed,
	describeVisit,
	History as HistorySchema,
	type HistoryEntry,
	recordVisit,
	evenSizes,
	MAX_SPLIT_TABS,
	normalSizes,
	type Split,
	SplitId,
	type SplitSide,
	withoutPane,
	ShellCommand,
	type Tab,
	TabId,
	TabZone,
	BrowserState as BrowserStateSchema,
	CONTENT_INSET,
	clearedToday,
	clampSidebarWidth,
	DEFAULT_PROFILE_ID,
	DEFAULT_THEME_ID,
	SIDEBAR_ANIMATION_MS,
	SIDEBAR_WIDTH,
	type Scheme,
	type ThemeColor,
	type ThemeId,
	type Toast,
	type ToastKind,
	ThemeId as ThemeIdSchema,
} from "@bark/protocol"
import { Context, Effect, type Fiber, Layer, Match, Option, Schedule, Schema, Semaphore } from "effect"
import {
	app,
	BaseWindow,
	clipboard,
	ClipboardItem,
	desktopCapturer,
	dialog,
	ipcMain,
	Menu,
	MenuItem,
	type MenuItemConstructorOptions,
	nativeTheme,
	session,
	ShareMenu,
	type BluetoothDevice,
	type Streams,
	WebContentsView,
	webFrameMain,
} from "electron"
import { ElectronChromeExtensions } from "electron-chrome-extensions"
import { installChromeWebStore, installExtension } from "electron-chrome-web-store"
import { randomUUID } from "node:crypto"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { arcThemes } from "./arc-themes.ts"
import { CLI_LINK, CommandLineTool, MCP_ADD_COMMAND } from "./cli-install.ts"
import {
	applyCssScript,
	boostCss,
	PICK_SCRIPT,
	runJsScript,
	savedBoosts,
	withBoost,
	withoutBoost,
	withZap,
} from "./boosts.ts"
import { importPlan } from "./arc.ts"
import { Arc } from "./arc-import.ts"
import { ARCHIVE_CHECK_MS, archivable, ArchiveStore, type ArchivingTab } from "./archive.ts"
import { makeDownloads } from "./downloads.ts"
import { GitHub } from "./github.ts"
import { Haptics } from "./haptics.ts"
import { LIVE_FOLDER_REFRESH, LIVE_FOLDER_STALE_MS } from "./live-folders.ts"
import {
	autoPictureInPicture,
	exitPageFullScreen,
	exitPictureInPicture,
	pauseMedia,
	playMedia,
	togglePictureInPicture,
} from "./media.ts"
import { nowPlayingOf, playingTabs } from "./now-playing.ts"
import { tintOfIcon } from "./favicon-tint.ts"
import { ICON_SCHEME, makeIcons } from "./favicons.ts"
import {
	type Bounds,
	findBounds,
	littleArcPageBounds,
	peekBounds,
	sidebarEasing,
	splitBounds,
	tabBounds,
	toastBounds,
} from "./layout.ts"
import { markdownLink } from "./markdown.ts"
import { sameSite } from "./link-sites.ts"
import { IncomingLinks } from "./links.ts"
import {
	type Decision,
	decodeDecisions,
	encodeDecisions,
	originOf,
	permissionsAsked,
	permissionsFor,
	undecided,
	verdictFor,
	withAnswer,
	withoutOrigin,
	withSetting,
} from "./permissions.ts"
import { makePrompts } from "./prompts.ts"
import { makeSignIns } from "./sign-ins.ts"
import {
	encodeSavedProfiles,
	profileDir,
	profilePartition,
	type ProfileMeta,
	readProfiles,
} from "./profiles.ts"
import {
	savedAgent,
	savedHistory,
	savedIntro,
	savedLayout,
	savedLiveFolders,
	savedPinnedExtensions,
	savedClosedTabs,
	savedTabs,
	savedThemes,
} from "./saved.ts"
import { Storage } from "./storage.ts"
import {
	describe as describePinned,
	dissolveFolder,
	findFolder,
	folderNode,
	foldersOf,
	insertNode,
	mapFolder,
	moveNode,
	parentOf,
	type PinnedTree,
	placeInPath,
	removeNode,
	savedOfTree,
	settle,
	tabNode,
	tabsOf as pinnedTabsOf,
	treeOfSaved,
} from "./pinned.ts"
import {
	gatherTabs,
	isSavedTab,
	moveTab,
	moveTabs,
	type Placed,
	placeInZone,
	type SavedClosedTab,
	type SavedTab,
	sleepy,
	trimHistory,
	withClosed,
	withoutTab,
} from "./tabs.ts"
import {
	activeTheme,
	addThemes,
	allThemes,
	deleteTheme,
	editActiveTheme,
	normalize,
	type SavedThemes,
	selectTheme,
	setActiveThemeMode,
} from "./themes.ts"
import { makeTimer } from "./timers.ts"
import { Updater } from "./updater.ts"
import { chromeUserAgent } from "./user-agent.ts"

const START_URL = "https://www.google.com"
const UI_URL = process.env.BARK_UI_URL
const UI_FILE = join(import.meta.dirname, "../../ui/dist/index.html")
/** The UI's build draws the overlays instead of the sidebar when it is loaded with this. */
const OVERLAY_QUERY = { view: "overlay" }
const PRELOAD = join(import.meta.dirname, "preload.cjs")
/** Every tab's page runs it, to tell the sidebar's media player what it plays (`media-preload.ts`). */
const MEDIA_PRELOAD = join(import.meta.dirname, "media-preload.cjs")
const EXTENSION_PRELOAD = join(import.meta.dirname, "extension-preload.cjs")
/**
 * How long a closed overlay's view may stay over the page waiting for the UI to say its exit is over
 * (`FinishedOverlayExit`, some 150ms in). Past it the view goes anyway, so a UI that never answers
 * cannot keep the page from being clicked.
 */
const OVERLAY_EXIT_DEADLINE_MS = 500
/** How long a closing page's `beforeunload` may take before the tab closes anyway. */
const UNLOAD_DEADLINE_MS = 1_000

/** Chromium's net error for a load that was stopped, or that became a download. */
const ERR_ABORTED = -3

/** How long a Web Bluetooth scan runs before the devices it found are offered. */
const BLUETOOTH_SCAN_MS = 2_000

/** A titled group of a chooser's menu: the screens, the windows, a page's devices. */
interface ChooserSection {
	readonly title: string
	readonly choices: ReadonlyArray<{ readonly id: string; readonly label: string }>
}
/** How long a toast shows, and how long its exit (`.toast-layer.leaving`) has before its view goes. */
const TOAST_MS = 2000
const TOAST_EXIT_MS = 200
/**
 * The intro's opening is longer than the other overlays' exits (`INTRO_BEATS` in the UI's
 * `introBeats.ts`), so its view may stay that much longer before it goes unasked.
 */
const INTRO_EXIT_DEADLINE_MS = 1500
/**
 * At launch the window waits for the intro's cover to be drawn before it shows. A UI that never says so
 * (`StartedIntro`) must not leave the browser without a window: past this it shows anyway.
 */
const INTRO_START_DEADLINE_MS = 2000
/** The UI's build draws a Little Arc's toolbar when it is loaded with this and the window's id. */
const littleArcQuery = (id: LittleArcId) => ({ view: "little", id })
/** A Little Arc opens small, as Arc's does: a glance at a link, not a second browser. */
const LITTLE_ARC_WIDTH = 960
const LITTLE_ARC_HEIGHT = 700
/**
 * What a shortcut does to the page the user is looking at when that is not a tab's: a Little Arc's, or
 * Peek's. Every other action runs on the main window (a Little Arc brings it forward first).
 */
const PageAction = Schema.Literals([
	"CloseTab",
	"CopyUrl",
	"CopyMarkdownUrl",
	"Reload",
	"ReloadWithoutCache",
	"GoBack",
	"GoForward",
	"ZoomIn",
	"ZoomOut",
	"ActualSize",
	"Print",
	"OpenDevTools",
])
type PageAction = typeof PageAction.Type
const isPageAction = Schema.is(PageAction)
/** Chrome Web Store ids to install at startup if missing, comma separated: a dev and test convenience. */
const PREINSTALL = (process.env.BARK_EXTENSIONS ?? "").split(",").filter((id) => id !== "")

const encodeState = Schema.encodeSync(BrowserStateSchema)
const encodeHistory = Schema.encodeSync(HistorySchema)
const decodeCommand = Schema.decodeUnknownOption(ShellCommand)
const decodeMediaReport = Schema.decodeUnknownOption(MediaReport)
/** What Zap's picker gives back: the zapped element's selector, or `null` when the user is done. */
const decodePicked = Schema.decodeUnknownOption(Schema.String)

/** Where the GitHub CLI says how to sign in, for a Pull Requests folder with no sign-in to read with. */
const GH_LOGIN_HELP = "https://cli.github.com/manual/gh_auth_login"

/**
 * How the window shows: `background` opens it behind the current app without focus, `hidden` never
 * shows it. Both are for agents launched with `bark launch`; pages in a hidden window report themselves
 * hidden, so `background` is the default there.
 */
const WINDOW_MODE = process.env.BARK_WINDOW

/** Where Arc keeps its spaces, and with them their themes. */
const arcSidebarFile = () => join(app.getPath("appData"), "Arc", "StorableSidebar.json")
/** Dragging on the theme editor edits the theme many times a second; it is written once it rests. */
const THEME_SAVE_DELAY_MS = 300
/**
 * The UI is sent the state at most once in this long. A burst of changes (pages loading at launch, an
 * import adding a hundred tabs) goes as one state, and a lone change still goes at once.
 */
const PUBLISH_INTERVAL_MS = 16
/** The Favorites and Pinned tabs are written this long after the sidebar last changed. */
const TABS_SAVE_DELAY_MS = 1000
/** How often the tabs are checked for any that have gone unseen long enough to sleep. */
const SLEEP_CHECK_MS = 60 * 1000
/** The browsing history is written this long after it last changed. */
const HISTORY_SAVE_DELAY_MS = 2000

/**
 * A profile while the browser runs: its session with its extensions, its tabs in the sidebar's order,
 * and what it remembers of its own (the tab it shows, pinned extensions, site permissions).
 */
interface Profile {
	readonly id: ProfileId
	name: string
	/** Its theme, which fills the window while it is the active profile. */
	themeId: ThemeId
	icon: ProfileIcon
	/**
	 * Where its files are: `sidebar.json`, `extensions.json`, `site-permissions.json`, `boosts.json`,
	 * `Extensions/`.
	 */
	readonly dir: string
	readonly partition: string
	readonly session: Electron.Session
	readonly extensions: ElectronChromeExtensions
	/** Its tabs' places, in the sidebar's order. */
	order: Array<Placed>
	/** Its Pinned tabs and folders (`pinned.ts`); the order's Pinned stretch is its tabs, depth first. */
	pinnedTree: PinnedTree
	activeTabId: TabId | null
	pinned: ReadonlySet<string>
	decisions: ReadonlyArray<Decision>
	/** What the user changed about sites for themselves (`boosts.ts`). */
	boosts: ReadonlyArray<Boost>
	/** The Favorites and Pinned tabs as last written, so an unchanged sidebar is not written again. */
	savedSnapshot: string
	/** Its closed tabs as last written to `closed-tabs.json`, likewise. */
	closedSnapshot: string
	/** Its live folders, above its Pinned tabs, in the sidebar's order. */
	liveFolders: Array<Omit<LiveFolder, "profile">>
	/** The tabs it closed, the last on top, which ⇧⌘T brings back. Saved to `closed-tabs.json`. */
	closed: Array<ClosedTab>
	/** The pages it visited, newest first, saved to `history.json`. */
	history: ReadonlyArray<HistoryEntry>
	/** Whether `history` changed since it was last written. */
	historyChanged: boolean
	/** Its tabs shown side by side in Split View; a tab is in one split at most. */
	splits: Array<Split>
	/**
	 * The tab `extensions.addTab` is registering. The library activates every tab it is given and calls
	 * back `selectTab`, which would select background tabs; `openTab` decides that instead.
	 */
	adding: TabId | null
}

/** Where a profile's extensions live; the default profile keeps them where they were before profiles. */
const extensionsPathOf = ({ id, dir }: Pick<Profile, "id" | "dir">) =>
	id === DEFAULT_PROFILE_ID ? undefined : join(dir, "Extensions")

const pinnedExtensionsFile = (profile: Profile) => join(profile.dir, savedPinnedExtensions.name)
const liveFoldersFile = (profile: Profile) => join(profile.dir, savedLiveFolders.name)
/** What each site was allowed or refused in the site controls (`permissions.ts`). */
const sitePermissionsFile = (profile: Profile) => join(profile.dir, "site-permissions.json")
const boostsFile = (profile: Profile) => join(profile.dir, savedBoosts.name)
/**
 * The isolated world Zap's picker runs in, apart from the page's own scripts (world 0) and from Electron's
 * preload world (999). Agents read pages in a world of their own, made over DevTools (`control/pages.ts`).
 */
const ZAP_WORLD = 1042

/** What a profile saved of its own, read before it starts. */
interface SavedProfile {
	readonly liveFolders: Profile["liveFolders"]
	/** None for a profile from before extensions could be pinned. */
	readonly pinned: Option.Option<ReadonlySet<string>>
	readonly decisions: ReadonlyArray<Decision>
	readonly history: ReadonlyArray<HistoryEntry>
	readonly boosts: ReadonlyArray<Boost>
}

/** Where a sleeping tab was in its history, so it wakes with Back and Forward as they were. */
interface History {
	readonly entries: Array<Electron.NavigationEntry>
	readonly index: number
}

interface OpenTab {
	readonly id: TabId
	readonly profile: Profile
	/** Its page, or `null` while it sleeps. */
	view: WebContentsView | null
	/**
	 * Its page's WebContents, `null` while it sleeps. Kept apart because `view.webContents` reads as
	 * undefined once it is destroyed, while this still answers `id` and `isDestroyed()`.
	 */
	contents: Electron.WebContents | null
	/**
	 * The URL and title it sleeps with. Awake, `url` is what it was opened with until the first
	 * navigation commits.
	 */
	url: string
	title: string
	favicon: string | null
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
	 * When its page last made sound, or `null` when it has not since it loaded: such a tab is one the
	 * sidebar's media player can show (`now-playing.ts`).
	 */
	heardAt: number | null
	/** What its page last said of its media (`media-preload.ts`), or `null` when it has said nothing. */
	media: MediaReport | null
	/** Why its page could not load or went, which the UI draws in its place; `null` while all is well. */
	problem: PageProblem | null
}

const urlOf = (open: OpenTab) => {
	const url = live(open)?.getURL() ?? ""
	return url === "" ? open.url : url
}

/** The tab's page while it has one that is not destroyed. */
const live = (open: OpenTab) =>
	open.contents === null || open.contents.isDestroyed() ? undefined : open.contents

/** Until a woken tab's page commits, its title is still the one it slept with. */
const titleOf = (open: OpenTab) => {
	const contents = live(open)
	return contents === undefined || contents.getURL() === "" ? open.title : contents.getTitle()
}

/** A tab as it sleeps: saved, imported, or opened and not loaded yet. */
interface SleepingTab {
	readonly url: string
	readonly title?: string | undefined
	readonly favicon?: string | null | undefined
}

/** The page in Peek, floating over `opener`, the Favorite or Pinned tab whose link opened it. */
interface PeekPage {
	readonly owner: Profile
	readonly view: WebContentsView
	readonly opener: TabId
}

/** A Little Arc: a small window of its own, with a toolbar (the UI's build) over a page. */
interface LittleArcWindow {
	readonly id: LittleArcId
	readonly owner: Profile
	readonly window: BaseWindow
	readonly toolbar: WebContentsView
	readonly view: WebContentsView
	favicon: string | null
	/** What its toolbar says for a moment, as the main window's toast does. */
	toast: Toast | null
	/** The wait that takes the toast away again, dropped by a later toast and with the window. */
	toastWait: Fiber.Fiber<void> | undefined
}

/** A closed tab as ⇧⌘T brings it back: asleep, where it was in the sidebar, with Back and Forward. */
interface ClosedTab extends SleepingTab {
	readonly zone: TabZone
	/** Its place among its zone's tabs. */
	readonly index: number
	readonly history: History | null
}

/**
 * The tab's history as it is now: its page's, or the one it sleeps with. A page gone, or not committed
 * yet (it has only Chromium's empty first entry), has the one it last committed.
 */
const historyOf = (open: OpenTab): History | null => {
	const contents = live(open)
	if (contents === undefined) return open.history ?? open.committed
	if (contents.getURL() === "") return open.committed
	const entries = contents.navigationHistory.getAllEntries()
	return entries.length === 0 ? null : { entries, index: contents.navigationHistory.getActiveIndex() }
}

export class Browser extends Context.Service<Browser>()("bark/Browser", {
	make: Effect.gen(function* () {
		yield* Effect.promise(() => app.whenReady())
		const github = yield* GitHub
		const commandLineTool = yield* CommandLineTool
		const storage = yield* Storage
		const arc = yield* Arc
		const archiveStore = yield* ArchiveStore
		const haptics = yield* Haptics
		const incomingLinks = yield* IncomingLinks
		const updater = yield* Updater
		/** Runs what Electron's callbacks start, which are not Effects, with the layer's services. */
		const runFork = Effect.runForkWith(yield* Effect.context<never>())
		/** Writes the file in the background; one that cannot be written is logged (`storage.ts`). */
		const write = (file: string, text: string) => void runFork(storage.write(file, text))
		const userData = app.getPath("userData")
		const layoutFile = join(userData, savedLayout.name)
		const introFile = join(userData, savedIntro.name)
		const themesFile = join(userData, savedThemes.name)
		const agentFile = join(userData, savedAgent.name)
		/** The profiles and which is active; each profile's own files are in its directory (`profiles.ts`). */
		const profilesFile = join(userData, "profiles.json")

		const window = new BaseWindow({
			width: 1440,
			height: 900,
			minWidth: 720,
			minHeight: 480,
			titleBarStyle: "hiddenInset",
			trafficLightPosition: { x: 18, y: 18 },
			vibrancy: "sidebar",
			visualEffectState: "followWindow",
			show: false,
		})
		const ui = new WebContentsView({
			webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true },
		})
		ui.setBackgroundColor("#00000000")
		window.contentView.addChildView(ui)
		/**
		 * The command palette and the site controls float over the page, which the UI's view cannot: it
		 * sits under the tab, and raised above it its background would cover the page. So they share a
		 * transparent view of their own, loaded once and laid over everything only while one is open.
		 *
		 * It never leaves the window: closed, it waits at the bottom of the window's views, under the UI's,
		 * and is raised when one opens (`stackOverlay`). A view taken off the window is hidden, and
		 * Chromium drops its surface and tiles; laying it back over the page rebuilt them while the
		 * palette's entrance missed its first frames. Kept, it is still drawn when it is raised.
		 */
		const overlayView = new WebContentsView({
			webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true },
		})
		overlayView.setBackgroundColor("#00000000")
		window.contentView.addChildView(overlayView, 0)

		/** Every profile's tabs. */
		const tabs = new Map<TabId, OpenTab>()
		/** The tab each page is, by its `WebContents` id. */
		const tabOfContents = new Map<number, TabId>()
		let lastTabId = 0
		/** The icons that are `data:` URLs, which the UI loads from the shell instead (`favicons.ts`). */
		const icons = makeIcons()
		// The UI's views are in the default session.
		session.defaultSession.protocol.handle(ICON_SCHEME, (request) => {
			const source = icons.source(request.url)
			return source === undefined ? new Response(null, { status: 404 }) : fetch(source)
		})
		const iconUrl = (src: string | null) => (src === null ? null : icons.url(src))
		/** By icon, its main colour (`favicon-tint.ts`), or `undefined` while it is still being worked out. */
		const tints = new Map<string, ThemeColor | null | undefined>()
		const restoredLayout = savedLayout.read(yield* storage.read(layoutFile))
		let sidebarVisible = restoredLayout.sidebarVisible
		let sidebarWidth = restoredLayout.sidebarWidth
		/**
		 * A profile's first launch opens on the intro, over everything from the window's first frame. It
		 * is marked seen as it starts, so one that goes wrong is not what every launch after it opens on.
		 */
		const introduces = !savedIntro.read(yield* storage.read(introFile))
		if (introduces) write(introFile, savedIntro.write({ played: true }))
		let overlay: Overlay | null = introduces ? Overlay.cases.Intro.make({}) : null
		/** Set from an overlay's close until its view is off the page: the UI is animating it away. */
		let overlayExiting = false
		/** Takes a closed overlay's view off the page when the UI has not said its exit is over in time. */
		const overlayDeadline = yield* makeTimer
		/**
		 * Whether the overlay's view covers the window, or only the find bar at the tab's top right
		 * (`findBounds`), so the page keeps the pointer. It stays fitted to the bar while the bar animates
		 * away, and covers the window again once that is over.
		 */
		let overlayFits: "Window" | "FindBar" | "Toast" = "Window"
		/**
		 * The toast to show (`Toast`), from when a shortcut asks for it until it has shown long enough. It
		 * waits while an overlay animates away (Copy URL picked in the palette), and shows once that is over.
		 */
		let toast: Toast | null = null
		let lastToastId = 0
		/** Hides the toast once it has shown long enough, then lowers its view once its exit is over. */
		const toastTimer = yield* makeTimer
		/**
		 * The find bar's search while it is open: the tab it searches, the text it last searched for (empty
		 * before the first), and Chromium's id for that request, whose `found-in-page` answers count.
		 */
		let finding: { tab: TabId; text: string; requestId: number } | null = null
		/** How many times ⌘F was pressed: `Overlay.Find.request`. */
		let findRequests = 0
		/** Shows a window still waiting for the intro's cover (`INTRO_START_DEADLINE_MS`). */
		const introDeadline = yield* makeTimer
		/** The active tab's left edge: the sidebar's width or the inset, and in between while animating. */
		let tabLeft = sidebarVisible ? sidebarWidth : CONTENT_INSET
		let animation: ReturnType<typeof setInterval> | undefined
		/** The tab whose page is in its own full screen (a video's full screen button), filling the window. */
		let fullScreenTab: TabId | null = null
		/** Whether the window went full screen for that page, rather than already being so. */
		let fullScreenForPage = false
		/** The tabs whose video went into Picture in Picture on its own as they were left. */
		const autoPictured = new Set<TabId>()
		/** Whether Bark was left (another app, minimized, hidden) and its window has not had the focus since. */
		let appLeft = false
		/** Every theme, and in `themeId` the active profile's: the one the window shows. */
		let themes = savedThemes.read(yield* storage.read(themesFile))
		const themesSave = yield* makeTimer
		const appearance = (): Scheme => (nativeTheme.shouldUseDarkColors ? "Dark" : "Light")
		const savedProfiles = readProfiles(yield* storage.read(profilesFile), themes.themeId)
		const profiles: Array<Profile> = []
		/** The profile on screen. Set once the profiles are made below, before anything reads it. */
		let profile!: Profile
		/** How far the import from Arc is while its sheet is open or animating away. */
		let arcImport: ArcImport | null = null
		/** Bumped on every open of the sheet, so a slow read for an earlier one is dropped. */
		let arcScan = 0
		/** Whether an import is running: the sheet can close meanwhile, and opening it shows its progress. */
		let arcImporting = false
		/**
		 * Set once the window starts to close. Its views go with it, and each tab's `destroyed` follows the
		 * window's own: closing those tabs one by one would touch the destroyed window, and saving after
		 * each would forget the Favorites and Pinned tabs that are to be restored next time.
		 */
		let windowClosing = false
		const tearingDown = () => windowClosing || window.isDestroyed()
		let agent: AgentState = {
			enabled:
				process.env.BARK_CONTROL === "0" ? false : savedAgent.read(yield* storage.read(agentFile)),
			clients: 0,
			driving: [],
		}
		/** Who wants to hear about every change: the control server, for `watch` and agent control. */
		const listeners = new Set<() => void>()
		const stopListeners = new Set<() => void>()
		/**
		 * Asked before a download a driven tab starts; the control server sets it so the user decides.
		 * Without it, every download goes ahead.
		 */
		let admitDownload: ((contents: Electron.WebContents) => Effect.Effect<boolean>) | null = null
		/** Set while the browser does what an agent asked (`forAgent`). */
		let actingForAgent = false
		/** The tab groups, each with its tabs in the sidebar's order. A tab is in one group at most. */
		let groups: Array<TabGroup> = []
		/** The page in Peek while the overlay is `Peek`. */
		let peek: PeekPage | null = null
		/** The open Little Arc windows. */
		const littleArcs = new Map<LittleArcId, LittleArcWindow>()
		let lastLittleArcId = 0
		/** Asked of the system at launch, after Make Default Browser and whenever the window comes back. */
		let defaultBrowser = app.isDefaultProtocolClient("https")
		/** The Pinned folder whose name the sidebar is editing. */
		let renamingFolder: FolderId | null = null

		const tabIdOf = (contents: Electron.WebContents) => tabOfContents.get(contents.id)

		const tabOf = ({ id, zone }: Placed, open: OpenTab, folder: FolderId | null): Tab => {
			const contents = live(open)
			const history = contents?.navigationHistory
			return {
				id,
				url: urlOf(open),
				title: titleOf(open),
				zone,
				folder,
				favicon: iconUrl(open.favicon),
				tint: zone === "Favorite" ? tintOf(open) : null,
				loading: contents?.isLoading() ?? false,
				canGoBack: history?.canGoBack() ?? (open.history !== null && open.history.index > 0),
				canGoForward:
					history?.canGoForward() ??
					(open.history !== null && open.history.index < open.history.entries.length - 1),
				audible: contents?.isCurrentlyAudible() ?? false,
				muted: contents?.isAudioMuted() ?? false,
				problem: open.problem,
			}
		}

		/**
		 * The main colour of a tab's icon, which its Favorite tile's ring is drawn in: known, or `null` until
		 * it is, when the state is published again with it.
		 */
		const tintOf = (open: OpenTab): ThemeColor | null => {
			const src = open.favicon
			if (src === null) return null
			if (tints.has(src)) return tints.get(src) ?? null
			tints.set(src, undefined)
			void runFork(
				Effect.promise(() => tintOfIcon(open.profile.session, src)).pipe(
					Effect.tap((tint) =>
						Effect.sync(() => {
							tints.set(src, tint)
							if (tint !== null) publish()
						}),
					),
				),
			)
			return null
		}

		/** The sidebar's media players: the tabs off screen that are playing, or were until paused. */
		const nowPlaying = (): ReadonlyArray<NowPlaying> => {
			const playing = playingTabs(
				[...tabs.values()].flatMap((open) => {
					const contents = live(open)
					return contents === undefined
						? []
						: [
								{
									id: open.id,
									title: titleOf(open),
									url: urlOf(open),
									favicon: iconUrl(open.favicon),
									audible: contents.isCurrentlyAudible(),
									muted: contents.isAudioMuted(),
									heardAt: open.heardAt,
									media: open.media,
								},
							]
				}),
				shownIdsOf(profile),
			)
			// Only an artwork on the web: a `blob:` URL loads nowhere else, and a `data:` one would stay in the
			// icons' cache for good, however many a page sets.
			const artwork = (src: string) => (/^https?:\/\//i.test(src) && src.length <= 4096 ? src : null)
			return playing.map((tab) => nowPlayingOf(tab, artwork))
		}

		const siteOf = (contents: Electron.WebContents): Site => {
			const url = contents.getURL()
			const origin = originOf(url)
			return {
				origin,
				permissions: permissionsFor(profile.decisions, origin),
				muted: contents.isAudioMuted(),
				zoom: Math.round(contents.getZoomFactor() * 100),
				boostHost: boostHostOf(url),
				boost: boostFor(ownerOf(contents).boosts, url) ?? null,
			}
		}

		/** The permission requests waiting for an answer, every profile's, and what pages were allowed once. */
		const prompts = makePrompts()
		const signIns = makeSignIns()

		/** What the page in the tab was allowed once, for `verdictFor` and `undecided`. */
		const grantedOnceIn =
			(tab: TabId | undefined, origin: string | null) =>
			(permission: SitePermission): boolean =>
				tab !== undefined && origin !== null && prompts.grantedOnce(tab, origin, permission)

		/** The shown tab's first request to sign in, for its prompt; `null` when it waits for none. */
		const signInShown = (): SignInPrompt | null => {
			const shown = shownTab()
			const request = shown === undefined ? undefined : signIns.first(shown.id)
			if (request === undefined) return null
			const { id, host, realm, proxy } = request
			return { id, host, realm, proxy }
		}

		/** What the shown tab's first request still asks, for the prompt; `null` when it waits for nothing. */
		const promptShown = (): PermissionPrompt | null => {
			const shown = shownTab()
			const request = shown === undefined ? undefined : prompts.first(shown.id)
			if (request === undefined) return null
			const { id, origin, embedder, tab } = request
			const permissions = undecided(
				profile.decisions,
				origin,
				request.permissions,
				grantedOnceIn(tab, origin),
			)
			return { id, origin, embedder, permissions }
		}

		const activeSite = (): Site | null => {
			const contents = active()
			return contents === undefined ? null : siteOf(contents)
		}

		const tabsOf = (owner: Profile) => {
			const { folderOf } = describePinned(owner.pinnedTree, owner.id)
			return owner.order.flatMap((placed) => {
				const open = tabs.get(placed.id)
				return open === undefined ? [] : [tabOf(placed, open, folderOf.get(placed.id) ?? null)]
			})
		}

		const state = (): BrowserState => ({
			profiles: profiles.map((each, index) => ({
				id: each.id,
				name: each.name,
				themeId: each.themeId,
				icon: each.icon,
				// Only the profiles next to the active one can be swiped into view; the rest skip the work. The
				// active one's tabs are `tabs`.
				tabs:
					each !== profile && Math.abs(index - profiles.indexOf(profile)) <= 1 ? tabsOf(each) : [],
				activeTabId: each.activeTabId,
			})),
			activeProfileId: profile.id,
			tabs: tabsOf(profile),
			activeTabId: profile.activeTabId,
			sidebarVisible,
			sidebarWidth,
			overlay,
			site: activeSite(),
			prompt: promptShown(),
			signIn: signInShown(),
			extensions: profile.session.extensions
				.getAllExtensions()
				.map(({ id, name, version }) => ({ id, name, version, pinned: profile.pinned.has(id) })),
			downloads: downloads.list(),
			partition: profile.partition,
			themes: allThemes(themes),
			themeId: activeTheme(themes).id,
			appearance: appearance(),
			arcImport:
				arcImport?._tag === "Ready"
					? ArcImport.cases.Ready.make({ library: shownLibrary(arcImport.library) })
					: arcImport,
			groups: groupsShown(),
			liveFolders: profiles.flatMap((each) =>
				each.liveFolders.map((folder) => ({ ...folder, profile: each.id })),
			),
			archive: archiveShown(),
			closedTabs: profile.closed.length,
			folders: profiles.flatMap((each) => describePinned(each.pinnedTree, each.id).folders),
			renamingFolder,
			splits: profiles.flatMap((each) => each.splits),
			agent,
			nowPlaying: nowPlaying(),
			peek: peekShown(),
			littleArcs: [...littleArcs.values()].map(littleArcOf),
			defaultBrowser,
			update: updater.state(),
			toast: overlayFits === "Toast" ? toast : null,
			windowButtons: process.platform === "darwin" && window.isFullScreen(),
		})

		/**
		 * The active profile's Archive, with its icons served by the shell as the tabs' are. Its tabs go only
		 * to the two overlays that show them, the Archive and the palette, and not on every other change.
		 */
		const archiveShown = () => {
			const { after, tabs: archived } = archiveStore.of(profile.id)
			const showing = overlay?._tag === "Archive" || overlay?._tag === "Palette"
			return {
				after,
				tabs: showing ? archived.map((tab) => ({ ...tab, favicon: iconUrl(tab.favicon) })) : [],
			}
		}

		/** The page in Peek and its card, as the overlay's view draws the card's frame around it. */
		const peekShown = (): Peek | null => {
			if (overlay?._tag !== "Peek" || peek === null) return null
			const contents = peek.view.webContents
			if (contents.isDestroyed()) return null
			const { width, height } = window.getContentBounds()
			return {
				url: contents.getURL(),
				title: contents.getTitle(),
				loading: contents.isLoading(),
				frame: peekBounds(tabBounds(width, height, tabLeft)).card,
			}
		}

		const littleArcOf = (little: LittleArcWindow): LittleArc => {
			const contents = little.view.webContents
			const alive = !contents.isDestroyed()
			return {
				id: little.id,
				profile: little.owner.id,
				url: alive ? contents.getURL() : "",
				title: alive ? contents.getTitle() : "",
				favicon: iconUrl(little.favicon),
				loading: alive && contents.isLoading(),
				canGoBack: alive && contents.navigationHistory.canGoBack(),
				canGoForward: alive && contents.navigationHistory.canGoForward(),
				toast: little.toast,
			}
		}

		/** Arc's library with its icons served by the shell, as the tabs' are. */
		const shownLibrary = (library: ArcLibrary): ArcLibrary => {
			const item = (each: ArcItem): ArcItem => ({ ...each, favicon: iconUrl(each.favicon) })
			return {
				...library,
				favorites: library.favorites.map(item),
				spaces: library.spaces.map((space) => ({ ...space, pinned: space.pinned.map(item) })),
				extensions: library.extensions.map((each) => ({ ...each, icon: iconUrl(each.icon) })),
			}
		}

		/**
		 * Set while the saved tabs are opened at launch. Until every profile's are open, a write would
		 * save a profile not restored yet as empty, before it is read.
		 */
		let restoring = true

		const tabsSave = yield* makeTimer

		/**
		 * Writes each profile's tabs when they changed since the last write. `flush`
		 * is how: in the background, or at once for the last write before the window or the browser goes.
		 */
		const save = (flush: (file: string, text: string) => void = write) => {
			tabsSave.cancel()
			// Once the window closes its pages are going: what they were was saved as it started to close.
			if (restoring || tearingDown()) return
			for (const each of profiles) {
				const keep = (
					id: TabId,
					zone: TabZone,
					folder: FolderId | undefined,
				): SavedTab | undefined => {
					const open = tabs.get(id)
					if (open === undefined) return undefined
					let tab: SavedTab = {
						url: urlOf(open),
						zone,
						title: titleOf(open),
						favicon: open.favicon,
					}
					// The Archive counts how long a Today tab went unseen, across launches too.
					if (zone === "Today") tab = { ...tab, lastShown: open.lastShown }
					if (each.activeTabId === id) tab = { ...tab, active: true }
					if (folder !== undefined) tab = { ...tab, folder }
					// Back and Forward come back too; a tab on its first page has nothing more to keep.
					const history = historyOf(open)
					const trimmed =
						history === null || history.entries.length < 2 ? undefined : trimHistory(history)
					if (trimmed !== undefined) tab = { ...tab, history: trimmed }
					// A split comes back as one; Favorites are never in one.
					const split = each.splits.find((candidate) => candidate.tabs.includes(id))
					const size = split?.sizes[split.tabs.indexOf(id)]
					if (zone !== "Favorite" && split !== undefined && size !== undefined)
						tab = { ...tab, split: { id: split.id, size } }
					// So does a group, which holds Today tabs alone.
					const group = zone === "Today" ? groupOf(id) : undefined
					if (group !== undefined) {
						const { name, color, collapsed } = group
						tab = { ...tab, group: { id: group.id, name, color, collapsed } }
					}
					return tab
				}
				const kept = [
					...each.order.flatMap(({ id, zone }) => {
						const saved = zone === "Favorite" ? keep(id, zone, undefined) : undefined
						return saved === undefined ? [] : [saved]
					}),
					...savedOfTree(each.pinnedTree, (id, folder) => keep(id, "Pinned", folder)),
					// Today's tabs, newest first, as the sidebar shows them.
					...each.order.flatMap(({ id, zone }) => {
						const saved = zone === "Today" ? keep(id, zone, undefined) : undefined
						return saved === undefined ? [] : [saved]
					}),
				]
				const snapshot = savedTabs.write(kept)
				if (snapshot !== each.savedSnapshot) {
					each.savedSnapshot = snapshot
					flush(join(each.dir, savedTabs.name), snapshot)
				}
				const closed = savedClosedTabs.write(
					each.closed.map(({ url, title, favicon, zone, index, history }) => {
						let tab: SavedClosedTab = { url, zone, index }
						if (title !== undefined) tab = { ...tab, title }
						if (favicon !== undefined) tab = { ...tab, favicon }
						const trimmed = history === null ? undefined : trimHistory(history)
						if (trimmed !== undefined) tab = { ...tab, history: trimmed }
						return tab
					}),
				)
				if (closed !== each.closedSnapshot) {
					each.closedSnapshot = closed
					flush(join(each.dir, savedClosedTabs.name), closed)
				}
			}
		}

		const saveTabs = Effect.sync(() => save())

		const saveProfiles = () =>
			write(
				profilesFile,
				encodeSavedProfiles({
					profiles: profiles.map(({ id, name, themeId, icon }) => ({ id, name, themeId, icon })),
					active: profile.id,
				}),
			)

		const saveLayout = () => write(layoutFile, savedLayout.write({ sidebarWidth, sidebarVisible }))

		const publishing = yield* makeTimer
		let publishedAt = 0
		/** The history the palette's view has, by identity: each change makes a new one. */
		let sentHistory: ReadonlyArray<HistoryEntry> | null = null

		const sendState = () => {
			if (tearingDown()) return
			publishedAt = performance.now()
			const encoded = encodeState(state())

			// The palette searches the history, which goes to its view alone, before the state that opens it, and
			// again only once it changed.
			if (overlay?._tag === "Palette" && sentHistory !== profile.history) {
				sentHistory = profile.history
				if (!overlayView.webContents.isDestroyed())
					overlayView.webContents.send(Channel.history, encodeHistory(profile.history))
			}
			const toolbars = [...littleArcs.values()].map((little) => little.toolbar)
			for (const { webContents } of [ui, overlayView, ...toolbars]) {
				if (!webContents.isDestroyed()) webContents.send(Channel.state, encoded)
			}
			for (const listener of listeners) listener()
			// A title or icon changing is saved too, so a tab that comes back asleep shows them.
			tabsSave.startIfIdle(TABS_SAVE_DELAY_MS, saveTabs)
		}
		const publishState = Effect.sync(sendState)

		/** Sends the state to the UI once whatever else is changing now has changed too. */
		const publish = () =>
			publishing.startIfIdle(
				Math.max(0, PUBLISH_INTERVAL_MS - (performance.now() - publishedAt)),
				publishState,
			)

		/** The groups as the sidebar shows them: with the tabs still open, in its order, none empty. */
		const groupsShown = (): Array<TabGroup> =>
			groups.flatMap((group) => {
				const owner = tabs.get(group.tabs[0] ?? TabId.make(""))?.profile
				const ordered =
					owner === undefined
						? []
						: owner.order.flatMap(({ id }) =>
								group.tabs.includes(id) && tabs.has(id) ? [id] : [],
							)
				return ordered.length === 0 ? [] : [{ ...group, tabs: ordered }]
			})

		const groupOf = (tab: TabId) => groups.find((group) => group.tabs.includes(tab))

		const placeOf = (id: TabId) => tabs.get(id)?.profile.order.find((placed) => placed.id === id)
		const withZone = (placed: Placed, zone: TabZone): Placed => ({ ...placed, zone })

		/**
		 * Brings the profile's Pinned tree and its order into step after either changed (`pinned.ts`), and
		 * keeps each split one row (`keepSplitsWhole`).
		 */
		const settlePinned = (owner: Profile) => {
			const settled = settle(owner.pinnedTree, owner.order)
			owner.pinnedTree = settled.tree
			owner.order = settled.order
			keepSplitsWhole(owner)
		}

		/**
		 * Keeps each split one row: its tabs in one zone, next to each other in the split's order, and in
		 * Pinned in one folder. What moved one of them alone (a folder made of it, an agent's group, a drop
		 * on a folder) takes the rest along to where the first of them in the sidebar now is. A tab that went
		 * to Favorites leaves its split.
		 */
		const keepSplitsWhole = (owner: Profile) => {
			for (const split of [...owner.splits])
				for (const id of split.tabs) if (placeOf(id)?.zone === "Favorite") leaveSplit(owner, id)
			for (const split of owner.splits) {
				const at = split.tabs.map((id) => owner.order.findIndex((placed) => placed.id === id))
				const first = owner.order[Math.min(...at)]
				if (first === undefined || at.includes(-1)) continue
				const zones = new Set(split.tabs.map((id) => placeOf(id)?.zone))
				const together = at.every((place, index) => place === (at[0] ?? 0) + index)
				if (
					zones.size === 1 &&
					together &&
					(first.zone !== "Pinned" || siblingsInTree(owner, split.tabs))
				)
					continue
				owner.order = gatherTabs(owner.order, split.tabs, first.zone, first.id, withZone)
				if (first.zone === "Pinned") placeSplitInTree(owner, split.tabs, first.id)
			}
		}

		/** Whether the tabs sit next to each other, in this order, among one folder's children (or the top's). */
		const siblingsInTree = (owner: Profile, ids: ReadonlyArray<TabId>) => {
			const parent = parentOf(owner.pinnedTree, ids[0] ?? "")
			if (parent === undefined) return false
			const siblings =
				parent === null ? owner.pinnedTree : (findFolder(owner.pinnedTree, parent)?.children ?? [])
			const at = siblings.findIndex((node) => node.id === ids[0])
			return ids.every((id, index) => siblings[at + index]?.id === id)
		}

		/**
		 * Puts a Pinned split's tabs in the tree as one, in the split's order, where `lead` is: its place in
		 * the tree, or, when it is not in it yet, the place `settle` gives a lone tab there. Placing them one
		 * by one, `settle` could part them across a folder's edge. The order then follows the tree.
		 */
		const placeSplitInTree = (owner: Profile, members: ReadonlyArray<TabId>, lead: TabId) => {
			const rest = members.filter((id) => id !== lead)
			let tree = rest.reduce((next, id) => removeNode(next, id).tree, owner.pinnedTree)
			tree = settle(
				tree,
				owner.order.filter((placed) => !rest.includes(placed.id)),
			).tree
			const parent = parentOf(tree, lead) ?? null
			const siblings = parent === null ? tree : (findFolder(tree, parent)?.children ?? [])
			const at = Math.max(
				0,
				siblings.findIndex((node) => node.id === lead),
			)
			tree = removeNode(tree, lead).tree
			tree = members.reduce(
				(next, id, index) => insertNode(next, parent, at + index, tabNode(id)),
				tree,
			)
			const settled = settle(tree, owner.order)
			owner.pinnedTree = settled.tree
			owner.order = settled.order
		}

		/**
		 * Moves the tab to `zone` before the tab at `index` there; a tab in a split takes the split with it.
		 * Within Pinned it lands beside the tab before it, in that tab's folder. A Favorite is never in a
		 * split, so a tab made one leaves its split instead.
		 */
		const move = (id: TabId, zone: TabZone, index: number) => {
			const open = tabs.get(id)
			const owner = open?.profile
			if (open === undefined || owner === undefined) return
			// A Favorite or Pinned tab put in Today starts its time there now, not when it was last seen.
			if (zone === "Today" && placeOf(id)?.zone !== "Today") open.lastShown = Date.now()
			const before = owner === profile ? shownTabs() : []
			if (zone === "Favorite") leaveSplit(owner, id)
			const together = splitWith(id)?.tabs ?? [id]
			const pinnedIds = (order: ReadonlyArray<Placed>) =>
				order.flatMap((placed) => (placed.zone === "Pinned" ? [placed.id] : [])).join(" ")
			const next = moveTabs(owner.order, together, zone, index, withZone)
			// A Pinned tab moved somewhere else in Pinned leaves the tree, so `settle` places it again
			// where the order now has it; one that stays where it was keeps its folder.
			const replaced = zone === "Pinned" && pinnedIds(next) !== pinnedIds(owner.order)
			if (replaced)
				for (const each of together) owner.pinnedTree = removeNode(owner.pinnedTree, each).tree
			owner.order = next
			// A split goes where one tab would, as one.
			const lead = together[0]
			if (replaced && together.length > 1 && lead !== undefined) placeSplitInTree(owner, together, lead)
			settlePinned(owner)
			if (owner === profile) showTabs(before)
			publish()
		}

		/** The profile a Pinned folder is in. */
		const folderOwner = (id: FolderId) =>
			profiles.find((each) => findFolder(each.pinnedTree, id) !== undefined)

		/** Changes the profile's Pinned tree, and the order with it. */
		const changePinned = (owner: Profile, change: (tree: PinnedTree) => PinnedTree) => {
			owner.pinnedTree = change(owner.pinnedTree)
			settlePinned(owner)
			publish()
		}

		/**
		 * Pins the tab into `folder` (the top for `null`) before the child at `index` there, counted without
		 * the tab itself; a tab already Pinned moves there. A folder of another profile leaves it be.
		 */
		const movePinnedTab = (id: TabId, folder: FolderId | null, index: number) => {
			const owner = tabs.get(id)?.profile
			if (owner === undefined) return
			if (folder !== null && findFolder(owner.pinnedTree, folder) === undefined) return
			// A split goes as one, its tabs one after another.
			const together = splitWith(id)?.tabs ?? [id]
			owner.order = owner.order.map((placed) =>
				together.includes(placed.id) ? withZone(placed, "Pinned") : placed,
			)
			changePinned(owner, (tree) =>
				together.reduce(
					(next, each, at) => insertNode(next, folder, index + at, tabNode(each)),
					together.reduce((next, each) => removeNode(next, each).tree, tree),
				),
			)
		}

		const moveFolder = (id: FolderId, parent: FolderId | null, index: number) => {
			const owner = folderOwner(id)
			if (owner === undefined) return
			changePinned(owner, (tree) => moveNode(tree, id, parent, index))
		}

		/** Starts editing the folder's name in the sidebar, which takes the keyboard for it. */
		const renameFolderLater = (id: FolderId | null) => {
			renamingFolder = id
			if (id !== null) ui.webContents.focus()
			publish()
		}

		/** Takes the tab out of its split; a split left with one tab is no more. */
		const leaveSplit = (owner: Profile, id: TabId) => {
			const split = owner.splits.find((each) => each.tabs.includes(id))
			if (split === undefined) return
			const rest = split.tabs.filter((tab) => tab !== id)
			const first = rest[0]
			if (rest.length < 2 || first === undefined) {
				owner.splits = owner.splits.filter((each) => each !== split)
				return
			}
			const kept = { ...split, tabs: rest, sizes: withoutPane(split.sizes, split.tabs.indexOf(id)) }
			owner.splits = owner.splits.map((each) => (each === split ? kept : each))
			// The rest stay one row in the sidebar; the tab that left goes after it.
			const zone = placeOf(first)?.zone
			if (zone !== undefined) owner.order = gatherTabs(owner.order, rest, zone, first, withZone)
		}

		/**
		 * Shows `id` in Split View beside the active tab, at the page's `side`: joining the active tab's split,
		 * or making one with it, and focused. It leaves any other split it was in, and comes next to the
		 * split's other tabs in the sidebar, in their zone; already in the split, it moves to that side.
		 * Favorites, another profile's tabs and a fifth tab are refused.
		 */
		const splitWithTab = (id: TabId, side: SplitSide) => {
			const anchor = profile.activeTabId
			const joining = tabs.get(id)
			endTabDrag()
			if (anchor === null || joining === undefined || joining.profile !== profile) return
			const zone = placeOf(anchor)?.zone
			if (zone === undefined || zone === "Favorite" || placeOf(id)?.zone === "Favorite") return
			const current = splitWith(anchor)
			const members = current?.tabs ?? [anchor]
			const others = members.filter((tab) => tab !== id)
			const first = others[0]
			if (first === undefined) return
			const reordering = others.length < members.length
			if (!reordering && members.length >= MAX_SPLIT_TABS) return
			if (!reordering) leaveSplit(profile, id)
			const next = side === "Left" ? [id, ...others] : [...others, id]
			const shareOf = (tab: TabId) => current?.sizes[current.tabs.indexOf(tab)] ?? 0
			const split: Split = {
				id: current?.id ?? SplitId.make(randomUUID()),
				tabs: next,
				sizes: reordering ? normalSizes(next.map(shareOf), next.length) : evenSizes(next.length),
			}
			profile.splits =
				current === undefined
					? [...profile.splits, split]
					: profile.splits.map((each) => (each === current ? split : each))
			profile.order = gatherTabs(profile.order, next, zone, first, withZone)
			if (zone === "Pinned") placeSplitInTree(profile, next, first)
			settlePinned(profile)
			select(id)
		}

		/** Opens the typed address or search in a new tab at the right of the active tab's split. */
		const splitWithNewTab = (input: string) => {
			const anchor = profile.activeTabId
			const zone = anchor === null ? undefined : placeOf(anchor)?.zone
			const full = anchor !== null && (splitWith(anchor)?.tabs.length ?? 1) >= MAX_SPLIT_TABS
			// With nothing to split, or no room, it is a new tab like any other.
			if (zone === undefined || zone === "Favorite" || full) {
				openTab(profile, resolveInput(input), true, "Today")
				return
			}
			splitWithTab(addTab(profile, zone, { url: resolveInput(input) }).id, "Right")
		}

		/** Ends the split: its tabs are rows of their own again, and the focused one stays on screen. */
		const separateSplit = (owner: Profile, id: SplitId) => {
			const before = owner === profile ? shownTabs() : []
			owner.splits = owner.splits.filter((each) => each.id !== id)
			if (owner === profile) showTabs(before)
			publish()
		}

		const resizeSplit = (id: SplitId, sizes: ReadonlyArray<number>) => {
			for (const owner of profiles) {
				// Shares for another count of panes (one closed mid-drag) are stale, not a wish to even them out.
				owner.splits = owner.splits.map((each) =>
					each.id === id && sizes.length === each.tabs.length
						? { ...each, sizes: normalSizes(sizes, each.tabs.length) }
						: each,
				)
			}
			layout()
			publish()
		}

		/**
		 * A tab dragged in the sidebar can be dropped on the page's edges to show it in Split View there, when
		 * there is a page to split it with: the overlay's view lays drop targets over the page until the drag
		 * ends. Favorites stay out of splits, and a page in its own full screen is left alone.
		 */
		const beginTabDrag = (id: TabId) => {
			const shown = shownIdsOf(profile)
			const anchor = shown[0]
			if (overlay !== null || fullScreenTab !== null || anchor === undefined) return
			if (tabs.get(id)?.profile !== profile || (shown.length === 1 && anchor === id)) return
			if (placeOf(id)?.zone === "Favorite" || placeOf(anchor)?.zone === "Favorite") return
			openOverlay(Overlay.cases.SplitDrop.make({ tab: id }), false)
		}

		/** The drag is over: the drop targets go at once, with no exit to play. */
		const endTabDrag = () => {
			if (overlay?._tag !== "SplitDrop") return
			overlayDeadline.cancel()
			overlay = null
			overlayExiting = false
			stackOverlay()
			layout()
			publish()
		}

		/**
		 * Makes an empty folder in `parent` (the top for `null`) before the child at `index`, holding
		 * `tabs` (Pinned there, in order), and edits its name.
		 */
		const createFolder = (
			owner: Profile,
			parent: FolderId | null,
			index: number,
			add: ReadonlyArray<TabId>,
		): FolderId => {
			const id = FolderId.make(randomUUID())
			const mine = add.filter((tab) => tabs.get(tab)?.profile === owner)
			owner.order = owner.order.map((placed) =>
				mine.includes(placed.id) ? withZone(placed, "Pinned") : placed,
			)
			changePinned(owner, (tree) => {
				const rest = mine.reduce((each, tab) => removeNode(each, tab).tree, tree)
				return insertNode(rest, parent, index, folderNode(id, NEW_FOLDER_NAME, mine.map(tabNode)))
			})
			renameFolderLater(id)
			return id
		}

		/** Folds the Pinned tab `at` and `add` into a new folder where `at` is, as a drop of one on the other does. */
		const createFolderAt = (at: TabId, add: TabId) => {
			const owner = tabs.get(at)?.profile
			if (owner === undefined || at === add || tabs.get(add)?.profile !== owner) return
			if (placeOf(at)?.zone !== "Pinned") return
			const tree = removeNode(owner.pinnedTree, add).tree
			const parent = parentOf(tree, at) ?? null
			const siblings = parent === null ? tree : (findFolder(tree, parent)?.children ?? [])
			owner.pinnedTree = tree
			createFolder(
				owner,
				parent,
				siblings.findIndex((node) => node.id === at),
				[at, add],
			)
		}

		/** A new empty folder at the top of the profile on screen's Pinned tabs. */
		const newFolder = () => createFolder(profile, null, 0, [])

		const renameFolder = (id: FolderId, name: string) => {
			if (renamingFolder === id) renamingFolder = null
			const owner = folderOwner(id)
			const trimmed = name.trim().slice(0, FOLDER_NAME_MAX)
			if (owner === undefined || trimmed === "") return publish()
			changePinned(owner, (tree) => mapFolder(tree, id, (folder) => ({ ...folder, name: trimmed })))
		}

		const toggleFolderCollapsed = (id: FolderId) => {
			const owner = folderOwner(id)
			if (owner === undefined) return
			changePinned(owner, (tree) =>
				mapFolder(tree, id, (folder) => ({ ...folder, collapsed: !folder.collapsed })),
			)
		}

		/** Takes the folder away; what it held stays Pinned where it was, or is closed with it. */
		const removeFolder = (id: FolderId, closeTabs: boolean) => {
			const owner = folderOwner(id)
			const folder = owner === undefined ? undefined : findFolder(owner.pinnedTree, id)
			if (owner === undefined || folder === undefined) return
			// Closed first, so they never show outside the folder on the way.
			if (closeTabs) for (const tab of pinnedTabsOf(folder.children)) close(tab)
			changePinned(owner, (tree) => (closeTabs ? removeNode(tree, id).tree : dissolveFolder(tree, id)))
			// The folder being named may have been this one or inside it.
			if (renamingFolder !== null && folderOwner(renamingFolder) === undefined) renamingFolder = null
		}

		/** A folder's name with the folders it is in, for menus: `Work › Docs`. */
		const folderPath = (tree: PinnedTree, id: FolderId): string => {
			const folder = findFolder(tree, id)
			const parent = parentOf(tree, id) ?? null
			const name = folder?.name ?? ""
			return parent === null ? name : `${folderPath(tree, parent)} › ${name}`
		}

		const folderMenu = (id: FolderId) => {
			const owner = folderOwner(id)
			const folder = owner === undefined ? undefined : findFolder(owner.pinnedTree, id)
			if (owner === undefined || folder === undefined) return
			const count = pinnedTabsOf(folder.children).length
			Menu.buildFromTemplate([
				{ label: "Rename Folder…", click: () => renameFolderLater(id) },
				{
					label: folder.collapsed ? "Expand Folder" : "Collapse Folder",
					click: () => toggleFolderCollapsed(id),
				},
				{
					label: "New Folder Inside",
					click: () => {
						if (folder.collapsed) toggleFolderCollapsed(id)
						createFolder(owner, id, 0, [])
					},
				},
				{ type: "separator" },
				{ label: "Remove Folder, Keep Tabs", click: () => removeFolder(id, false) },
				{
					label: count === 1 ? "Delete Folder and Its Tab" : `Delete Folder and Its ${count} Tabs`,
					enabled: count > 0,
					click: () => removeFolder(id, true),
				},
			]).popup({ window })
		}

		/**
		 * Puts tabs in the group, out of any other, and moves them together in Today: after the group's
		 * last tab, or to the top of Today for a new group. Tabs of another profile than the group's stay
		 * out.
		 */
		const addToGroup = (id: GroupId, add: ReadonlyArray<TabId>) => {
			const group = groups.find((each) => each.id === id)
			if (group === undefined) return
			const owner = tabs.get(group.tabs[0] ?? add[0] ?? TabId.make(""))?.profile
			if (owner === undefined) return
			const joining = add.filter((tab) => tabs.get(tab)?.profile === owner && !group.tabs.includes(tab))
			// A group's tabs are Today rows of their own: a tab joining one leaves its split.
			const before = owner === profile ? shownTabs() : []
			for (const tab of joining) leaveSplit(owner, tab)
			groups = groups.map((each) =>
				each.id === id
					? { ...each, tabs: [...each.tabs, ...joining] }
					: { ...each, tabs: each.tabs.filter((tab) => !joining.includes(tab)) },
			)
			const today = () => owner.order.filter((placed) => placed.zone === "Today")
			const together = [...group.tabs]
			for (const tab of joining) {
				// `moveTab` counts the index among the zone's other tabs.
				const others = today().filter((placed) => placed.id !== tab)
				const last = others.filter((placed) => together.includes(placed.id)).at(-1)
				const index = last === undefined ? 0 : others.findIndex((placed) => placed.id === last.id) + 1
				owner.order = moveTab(owner.order, tab, "Today", index, withZone)
				together.push(tab)
			}
			// A Pinned tab that joined left Pinned, and so its folder.
			settlePinned(owner)
			if (owner === profile) showTabs(before)
			publish()
		}

		const createGroup = (name: string, color: GroupColor, add: ReadonlyArray<TabId>): GroupId => {
			const id = GroupId.make(randomUUID())
			groups = [...groups, { id, name, color, collapsed: false, tabs: [] }]
			addToGroup(id, add)
			publish()
			return id
		}

		const ungroup = (remove: ReadonlyArray<TabId>) => {
			groups = groups.map((each) => ({
				...each,
				tabs: each.tabs.filter((tab) => !remove.includes(tab)),
			}))
			publish()
		}

		const toggleGroupCollapsed = (id: GroupId) => {
			groups = groups.map((each) => (each.id === id ? { ...each, collapsed: !each.collapsed } : each))
			publish()
		}

		const closeGroup = (id: GroupId) => {
			const group = groups.find((each) => each.id === id)
			groups = groups.filter((each) => each.id !== id)
			for (const tab of group?.tabs ?? []) close(tab)
			publish()
		}

		/** The tab on screen, which is the active profile's active tab: in a split, its focused pane. */
		const shownTab = () => (profile.activeTabId === null ? undefined : tabs.get(profile.activeTabId))

		/** The split the tab is in, if it is in one. */
		const splitWith = (id: TabId) => tabs.get(id)?.profile.splits.find((split) => split.tabs.includes(id))

		/** The tabs the profile shows when it is on screen: its active tab's split, or the active tab alone. */
		const shownIdsOf = (owner: Profile): ReadonlyArray<TabId> =>
			owner.activeTabId === null ? [] : (splitWith(owner.activeTabId)?.tabs ?? [owner.activeTabId])

		/** The tabs on screen, left to right. */
		const shownTabs = () =>
			shownIdsOf(profile).flatMap((id) => {
				const open = tabs.get(id)
				return open === undefined ? [] : [open]
			})

		const isShown = (id: TabId) => shownIdsOf(profile).includes(id)

		/** Whether the overlay's view is over the page: while one is open, and while it animates away. */
		const overlayShown = () => overlay !== null || overlayExiting || overlayFits === "Toast"

		/**
		 * Over everything while shown; otherwise at the bottom, under the UI's view, still drawing. The
		 * page in Peek floats over it, inside the card the overlay draws.
		 */
		const stackOverlay = () => {
			if (overlayShown()) stack(overlayView)
			else stack(overlayView, 0)
			if (peek !== null) stack(peek.view)
		}

		/**
		 * Puts the view at `index` among the window's views, or on top of them. One already there is left
		 * alone: adding a view again moves it in the native view tree, which costs the main thread a few
		 * milliseconds on every tab switch even when nothing moves.
		 *
		 * On top is `addChildView` with no index at all: Electron reads an `undefined` one as 0, the bottom,
		 * which put the tab under the UI's view in 0.1.5 (a blank page, its video still playing).
		 */
		const stack = (view: Electron.View, index?: number) => {
			const children = window.contentView.children
			const at = children.indexOf(view)
			if (at !== -1 && at === (index ?? children.length - 1)) return
			if (index === undefined) window.contentView.addChildView(view)
			else window.contentView.addChildView(view, index)
		}

		/** The panes of the split on screen in the page's place `bounds`, or the page alone. */
		const panesOf = (bounds: Bounds) => {
			const shown = shownIdsOf(profile)
			const split = shown.length > 1 ? splitWith(shown[0] ?? TabId.make("")) : undefined
			return split === undefined ? [bounds] : splitBounds(bounds, split.sizes)
		}

		/** Where the tab is in the page's place `bounds`: its pane in the split on screen, or all of it. */
		const paneOf = (bounds: Bounds, id: TabId | null) => {
			const index = id === null ? -1 : shownIdsOf(profile).indexOf(id)
			return panesOf(bounds)[index] ?? bounds
		}

		/**
		 * Lays the tabs on screen over the page's place: the active tab, or its split's panes side by side.
		 */
		const placeTabs = (width: number, height: number) => {
			const bounds = tabBounds(width, height, tabLeft)
			const shown = shownIdsOf(profile)
			const panes = panesOf(bounds)
			// Tabs agents drive render under it, in the same place, so they draw at the size they show at. Under
			// a split they sit under its first pane, so they never show in the gaps or cover the dividers.
			const hidden = panes[0] ?? bounds
			for (const id of agent.driving) if (!shown.includes(id)) tabs.get(id)?.view?.setBounds(hidden)
			shown.forEach((id, index) => {
				// A page in its own full screen (a video's full screen button) fills the window, sidebar and all.
				const box = id === fullScreenTab ? { x: 0, y: 0, width, height } : (panes[index] ?? bounds)
				const open = tabs.get(id)
				open?.view?.setBounds(box)
				// A page that could not load or crashed is blank: it steps aside for the UI's page saying why.
				open?.view?.setVisible(open.problem === null)
			})
			if (peek !== null) {
				peek.view.setBounds(peekBounds(bounds).page)
				// The card the overlay draws around it moves with it.
				publish()
			}
		}

		const layout = () => {
			const { width, height } = window.getContentBounds()
			ui.setBounds({ x: 0, y: 0, width, height })
			// The find bar hangs over the page it searches: in a split, that page's pane. Taking a dragged tab at
			// the page's edges, the overlay covers only the page: the drag may still land in the sidebar.
			const page = tabBounds(width, height, tabLeft)
			overlayView.setBounds(
				overlayFits === "FindBar"
					? findBounds(paneOf(page, finding?.tab ?? profile.activeTabId))
					: overlayFits === "Toast"
						? toastBounds(page)
						: overlay?._tag === "SplitDrop"
							? page
							: { x: 0, y: 0, width, height },
			)
			placeTabs(width, height)
		}

		const stopAnimation = () => {
			if (animation !== undefined) clearInterval(animation)
			animation = undefined
		}

		/**
		 * Slides the tab's left edge to `target` on the curve the UI's CSS slides the sidebar on, from
		 * wherever it is, so a second Cmd+S mid-way turns it around smoothly.
		 */
		const animateTabLeft = (target: number) => {
			stopAnimation()
			const from = tabLeft
			const start = performance.now()
			animation = setInterval(() => {
				if (tearingDown()) return stopAnimation()
				const progress = Math.min(1, (performance.now() - start) / SIDEBAR_ANIMATION_MS)
				tabLeft = from + (target - from) * sidebarEasing(progress)
				// Only the tab moves: the UI's and the overlay's views keep their bounds.
				const { width, height } = window.getContentBounds()
				placeTabs(width, height)
				if (progress === 1) stopAnimation()
			}, 1000 / 120)
		}

		const toggleSidebar = () => {
			sidebarVisible = !sidebarVisible
			// With the sidebar gone the traffic lights would sit over the page, so Arc hides them too.
			if (process.platform === "darwin") window.setWindowButtonVisibility(sidebarVisible)
			publish()
			animateTabLeft(sidebarVisible ? sidebarWidth : CONTENT_INSET)
			saveLayout()
		}

		/**
		 * A drag of the sidebar's edge stops a show or hide in progress. The page stays where it is in the
		 * window's views: macOS sends the whole drag to the view it started in, the UI's, even over the page.
		 */
		const beginResize = () => stopAnimation()

		const resize = (width: number) => {
			if (!sidebarVisible) return
			sidebarWidth = clampSidebarWidth(width)
			tabLeft = sidebarWidth
			layout()
			publish()
		}

		const endResize = () => saveLayout()

		/**
		 * Selects the tab, switching to its profile first when it is another's. A tab in a split brings the
		 * whole split on screen, with the tab as its focused pane.
		 */
		const select = (id: TabId) => {
			const next = tabs.get(id)
			if (next === undefined) return
			// The find bar searches one page, so it closes when another is shown, as Arc's does.
			if (overlay?._tag === "Find" && finding?.tab !== id) closeOverlay()
			// Peek floats over the tab it was opened from; going to another tab leaves it.
			if (overlay?._tag === "Peek") closeOverlay()
			const before = shownTabs()
			// Another tab selected, a pane's own full screen ends, as a tab's does when it is left.
			const full = fullScreenTab === null || fullScreenTab === id ? undefined : tabs.get(fullScreenTab)
			const fullContents = full === undefined ? undefined : live(full)
			if (fullContents !== undefined) void runFork(exitPageFullScreen(fullContents))
			if (profile !== next.profile) showProfile(next.profile)
			profile.activeTabId = id
			showTabs(before)
			const view = next.view ?? wake(next)
			profile.extensions.selectTab(view.webContents)
			// The prompt and the page's drop targets leave the keyboard to the page; anything else over it keeps it.
			if (overlay === null || overlay._tag === "PermissionPrompt" || overlay._tag === "SplitDrop")
				view.webContents.focus()
			// A request the tab made in the background is asked now that it shows.
			syncPrompt()
			publish()
		}

		/**
		 * Puts the tabs the profile on screen shows on screen, waking any that sleep, and takes off it the
		 * tabs of `before` that it no longer shows.
		 */
		const showTabs = (before: ReadonlyArray<OpenTab>) => {
			const after = shownTabs()
			for (const each of before) if (!after.includes(each)) hide(each)
			for (const each of after) {
				const view = each.view ?? wake(each)
				each.lastShown = Date.now()
				// Back on the tab, the video Picture in Picture took away when it was left comes back to it.
				if (autoPictured.delete(each.id)) void runFork(exitPictureInPicture(view.webContents))
				stack(view)
			}
			// A pane in its own full screen stays over the panes beside it.
			const full = fullScreenTab === null ? undefined : tabs.get(fullScreenTab)
			if (full?.view != null && after.includes(full)) stack(full.view)
			// A tab selected under the overlay (a link an extension opened, or the palette's pick while the
			// palette fades) stays under it.
			stackOverlay()
			layout()
		}

		/**
		 * A click in a pane of the split on screen focuses it, as in Arc: it becomes the active tab, which the
		 * address bar, the site controls and the actions act on.
		 */
		const focusPane = (id: TabId) => {
			if (tearingDown() || profile.activeTabId === id || !isShown(id)) return
			const open = tabs.get(id)
			const contents = open === undefined ? undefined : live(open)
			if (open === undefined || contents === undefined) return
			if (overlay?._tag === "Find" && finding?.tab !== id) closeOverlay()
			profile.activeTabId = id
			open.lastShown = Date.now()
			profile.extensions.selectTab(contents)
			// A request the pane made while another had the focus is asked now.
			syncPrompt()
			publish()
		}

		/**
		 * Floats the tab's video playing with sound in Picture in Picture, to come back when it is seen again.
		 * The page answers a moment later: when the tab is back in sight by then (a quick ⌘-Tab there and
		 * back, a tab left and selected again), the video comes straight back rather than floating over it.
		 */
		const floatVideo = (id: TabId, contents: Electron.WebContents) =>
			void runFork(
				autoPictureInPicture(contents).pipe(
					Effect.flatMap((result) => {
						if (result !== "Entered") return Effect.void
						if (!appLeft && isShown(id) && !tearingDown())
							return Effect.asVoid(exitPictureInPicture(contents))
						autoPictured.add(id)
						return Effect.void
					}),
				),
			)

		/**
		 * Bark left for another app, minimized or hidden: the video playing in a tab on screen floats on, as
		 * it does when the tab is left for another.
		 */
		const floatShownVideos = () => {
			if (tearingDown()) return
			appLeft = true
			for (const each of shownTabs()) {
				const contents = live(each)
				if (contents !== undefined) floatVideo(each.id, contents)
			}
		}

		/** Back in the window, the videos that floated as Bark was left come back to their tabs on screen. */
		const landShownVideos = () => {
			if (tearingDown()) return
			appLeft = false
			for (const each of shownTabs()) {
				const contents = live(each)
				if (contents !== undefined && autoPictured.delete(each.id))
					void runFork(exitPictureInPicture(contents))
			}
		}

		/** Takes the tab off the screen; it was last seen now. */
		const hide = (shown: OpenTab) => {
			shown.lastShown = Date.now()
			const contents = live(shown)
			if (contents !== undefined) {
				// Its full screen ends with it, and the video it was playing floats on, as in Arc.
				if (shown.id === fullScreenTab) void runFork(exitPageFullScreen(contents))
				floatVideo(shown.id, contents)
			}
			// A tab an agent drives stays in the window, under the one shown, so it keeps rendering.
			if (shown.view !== null && !isDriven(shown.id)) window.contentView.removeChildView(shown.view)
		}

		const active = () => {
			const shown = shownTab()
			return shown === undefined ? undefined : live(shown)
		}

		const isDriven = (id: TabId) => agent.driving.includes(id)

		/** Which page opened each tab or popup window, for a download in it to count as its opener's. */
		const openers = new Map<TabId, TabId>()

		/** Whether an agent drives the page, or a page that opened it (a link to a new tab, a popup). */
		/** Which tab opened each popup window (an OAuth sign-in, a payment sheet), by its page. */
		const windowOpeners = new Map<number, TabId>()

		const drivenOrOpenedByDriven = (contents: Electron.WebContents) => {
			let at: TabId | undefined = tabIdOf(contents) ?? windowOpeners.get(contents.id)
			for (let hops = 0; at !== undefined && hops < 10; hops++) {
				if (isDriven(at)) return true
				at = openers.get(at)
			}
			return false
		}

		/**
		 * A tab an agent drives keeps rendering while it is in the background, so it can be screenshotted
		 * and clicked without being switched to: its view stays in the window, just over the UI's view and
		 * under the tab on screen, and Chromium does not throttle it.
		 */
		const keepRendering = (id: TabId, rendering: boolean) => {
			const open = tabs.get(id)
			if (open === undefined) return
			const view = open.view ?? (rendering ? wake(open) : null)
			if (view === null) return
			view.webContents.setBackgroundThrottling(!rendering)
			if (isShown(id)) return
			if (rendering) {
				window.contentView.addChildView(view, window.contentView.children.indexOf(ui) + 1)
				layout()
			} else window.contentView.removeChildView(view)
		}

		/** The control server tells the browser who is connected and which tabs they act on. */
		const setAgent = (next: Pick<AgentState, "clients" | "driving">) => {
			const before = new Set(agent.driving)
			const after = new Set(next.driving.filter((id) => tabs.has(id)))
			agent = { ...agent, clients: next.clients, driving: [...after] }
			for (const id of before) if (!after.has(id)) keepRendering(id, false)
			for (const id of after) if (!before.has(id)) keepRendering(id, true)
			publish()
		}

		const toggleAgentControl = () => {
			agent = { ...agent, enabled: !agent.enabled }
			write(agentFile, savedAgent.write({ enabled: agent.enabled }))
			publish()
		}

		const stopAgents = () => {
			for (const listener of stopListeners) listener()
		}

		/**
		 * Puts the profile on screen with the tab it last showed. Its tabs kept running while it was away,
		 * as Arc's spaces do. With no tab, the window shows the empty state, and the site controls close.
		 */
		const selectProfile = (next: Profile) => {
			if (next === profile) return
			// Peek floats over a tab of the profile on screen, and goes with it.
			if (overlay?._tag === "Peek") closeOverlay()
			for (const each of shownTabs()) hide(each)
			showProfile(next)
			if (profile.activeTabId !== null) return select(profile.activeTabId)
			if (overlay?._tag === "SiteControls" || overlay?._tag === "Find") closeOverlay()
			ui.webContents.focus()
			syncPrompt()
			publish()
		}

		const profileOf = (id: ProfileId) => profiles.find((each) => each.id === id)

		const stepProfile = (step: number) => {
			const index = profileStep(profiles.indexOf(profile), profiles.length, step)
			const next = index === null ? undefined : profiles[index]
			if (next !== undefined) selectProfile(next)
		}

		/**
		 * Lays the overlay's view over the window and gives it the keyboard, unless it is only peeking (the
		 * downloads on hover), when the page keeps it.
		 */
		const openOverlay = (next: Overlay, focus = true) => {
			// Opened while the last one animates away: the view stays, and the UI turns the exit around.
			overlayDeadline.cancel()
			overlayExiting = false
			// Another overlay in the find bar's place ends its search.
			if (overlay?._tag === "Find" && next._tag !== "Find") stopFinding()
			if (next._tag !== "Peek") dropPeek()
			overlay = next
			overlayFits = next._tag === "Find" ? "FindBar" : "Window"
			// A toast showing gives the view up to the overlay, and goes.
			toast = null
			stackOverlay()
			layout()
			if (focus) overlayView.webContents.focus()
			publish()
		}

		/** Lowers the overlay's view under the UI's once its exit is over; the page gets the pointer back. */
		const finishOverlayExit = () => {
			if (overlay !== null || !overlayExiting || tearingDown()) return
			overlayDeadline.cancel()
			overlayExiting = false
			stackOverlay()
			if (!arcImporting) arcImport = null
			// Lowered under the UI's view, it covers the window again, ready for the next overlay.
			if (overlayFits === "FindBar") {
				overlayFits = "Window"
				layout()
			}
			// A toast that waited for the overlay shows now.
			if (toast !== null) fitToast()
		}

		/**
		 * Fits the overlay's view around the toast while there is one and nothing else is over the page, and
		 * lowers it again once there is not. An overlay that opens takes the view, and with it the toast.
		 */
		const fitToast = () => {
			if (tearingDown() || overlay !== null || overlayExiting) return
			const fits = toast === null ? "Window" : "Toast"
			if (fits === overlayFits) return publish()
			overlayFits = fits
			stackOverlay()
			layout()
			publish()
		}

		/** Says what a shortcut did, in a toast at the bottom of the page (`Toast`). */
		const showToast = (kind: ToastKind) => {
			// An open overlay says what it did itself (the site controls' Copy Link turns to Copied).
			if (overlay !== null) return
			lastToastId += 1
			toast = { id: lastToastId, kind }
			toastTimer.restart(TOAST_MS, Effect.sync(hideToast))
			fitToast()
		}

		/** The toast leaves; its view stays fitted around it while it animates away. */
		const hideToast = () => {
			toast = null
			if (overlayFits !== "Toast") return
			publish()
			toastTimer.restart(TOAST_EXIT_MS, Effect.sync(fitToast))
		}

		/**
		 * Closes the overlay. The page has the keyboard at once, and the overlay's view stays over it
		 * until the UI has animated the overlay away and says so, or the deadline passes.
		 */
		const closeOverlay = () => {
			if (overlay === null) return
			const deadline = overlay._tag === "Intro" ? INTRO_EXIT_DEADLINE_MS : OVERLAY_EXIT_DEADLINE_MS
			if (overlay._tag === "Find") stopFinding()
			// Peek's page goes at once; its frame fades in the overlay's view.
			if (overlay._tag === "Peek") dropPeek()
			// The prompt never had the keyboard, so it leaves it wherever it is (the page, or the sidebar).
			const hadKeyboard = overlay._tag !== "PermissionPrompt"
			overlay = null
			overlayExiting = true
			overlayDeadline.restart(deadline, Effect.sync(finishOverlayExit))
			if (hadKeyboard) (active() ?? ui.webContents).focus()
			// The palette or a popover opened over a prompt; closed, it gives the prompt back.
			syncPrompt()
			publish()
		}

		/**
		 * Opens the prompt while the shown tab has a request waiting and nothing else is over the page, and
		 * closes it once the tab waits for nothing. Another overlay opened over the prompt takes its place
		 * and leaves the request waiting, which `closeOverlay` brings back.
		 */
		const syncPrompt = () => {
			if (tearingDown()) return
			const shown = shownTab()
			const signing = shown !== undefined && signIns.first(shown.id) !== undefined
			const waiting = shown !== undefined && prompts.first(shown.id) !== undefined
			// A page waiting to sign in shows nothing until it has, so its prompt goes before a permission
			// prompt, and takes the keyboard to be typed in.
			if (signing && (overlay === null || overlay._tag === "PermissionPrompt"))
				openOverlay(Overlay.cases.SignIn.make({}))
			else if (!signing && overlay?._tag === "SignIn") closeOverlay()
			// The page keeps the keyboard: a prompt that appears mid-typing must not take the keystrokes.
			else if (waiting && overlay === null) openOverlay(Overlay.cases.PermissionPrompt.make({}), false)
			else if (!waiting && overlay?._tag === "PermissionPrompt") closeOverlay()
			else publish()
		}

		/**
		 * Answers every waiting request that no longer needs anyone: an answer remembered for its origin, a
		 * page allowed once, or the site controls deciding it while it waited.
		 */
		const settlePrompts = () => {
			prompts.settle((request) => {
				const owner = tabs.get(request.tab)?.profile
				if (owner === undefined) return false
				return Match.value(
					verdictFor(
						owner.decisions,
						request.origin,
						request.permissions,
						grantedOnceIn(request.tab, request.origin),
					),
				).pipe(
					Match.when("Allow", () => true),
					Match.when("Block", () => false),
					Match.when("Ask", () => undefined),
					Match.exhaustive,
				)
			})
			syncPrompt()
		}

		/** Whether the tab's page, or a frame still in it, is on `origin`: who asked is still there to answer. */
		const onPage = (tab: TabId, origin: string) => {
			const open = tabs.get(tab)
			const contents = open === undefined ? undefined : live(open)
			return (
				contents !== undefined &&
				contents.mainFrame.framesInSubtree.some((frame) => originOf(frame.url) === origin)
			)
		}

		/** Refuses the tab's requests from frames that have left the page (removed, or gone elsewhere). */
		const dropLeftFrames = (tab: TabId) => {
			prompts.settle((request) =>
				request.tab === tab && !onPage(tab, request.origin) ? false : undefined,
			)
			syncPrompt()
		}

		/**
		 * The person answered the prompt. Allow and Block are remembered for the origin, which settles this
		 * request and any other waiting on the same; Allow Once grants this page; Dismiss refuses this request.
		 */
		const answerPrompt = (id: PromptId, answer: PromptAnswer) => {
			const request = prompts.get(id)
			const owner = request === undefined ? undefined : tabs.get(request.tab)?.profile
			if (request === undefined || owner === undefined) return
			const { tab, origin } = request
			// A frame that left the page meanwhile is not given anything, least of all for good.
			if (!onPage(tab, origin)) return dropLeftFrames(tab)
			const asking = undecided(owner.decisions, origin, request.permissions, grantedOnceIn(tab, origin))
			Match.value(answer).pipe(
				Match.whenOr("Allow", "Block", (setting) =>
					savePermissions(withAnswer(owner.decisions, origin, asking, setting), owner),
				),
				Match.when("AllowOnce", () => prompts.grantOnce(tab, origin, asking)),
				Match.when("Dismiss", () => prompts.dismiss(id)),
				Match.exhaustive,
			)
			settlePrompts()
		}

		/**
		 * A site, or a frame in it, asked for permissions. Blocked or allowed, it has its answer at once;
		 * otherwise it waits for the prompt in its tab, shown when the tab is. Only a tab can show a prompt
		 * and only an origin can be remembered, so a page that is neither (a popup window, a `file:` page) is
		 * refused what is still Ask.
		 */
		const requestPermission = (
			owner: Profile,
			contents: Electron.WebContents,
			details: Electron.PermissionRequest,
			permissions: ReadonlyArray<SitePermission>,
			respond: (granted: boolean) => void,
		) => {
			const tab = tabIdOf(contents)
			const origin = originOf(details.requestingUrl)
			const verdict = verdictFor(owner.decisions, origin, permissions, grantedOnceIn(tab, origin))
			// Asked again for what this page was refused by a dismissed prompt, it is refused without asking.
			const dismissed =
				tab !== undefined &&
				origin !== null &&
				undecided(owner.decisions, origin, permissions, grantedOnceIn(tab, origin)).every(
					(permission) => prompts.dismissed(tab, origin, permission),
				)
			const immediate = Match.value(verdict).pipe(
				Match.when("Allow", () => true),
				Match.when("Block", () => false),
				// Without a tab to prompt in, or an origin to remember, there is nobody to ask.
				Match.when("Ask", () =>
					tab === undefined || origin === null || dismissed || tearingDown() ? false : undefined,
				),
				Match.exhaustive,
			)
			if (immediate !== undefined || tab === undefined || origin === null)
				return respond(immediate === true)
			const page = originOf(contents.getURL())
			const embedder = !details.isMainFrame && page !== origin ? page : null
			prompts.add({ tab, origin, embedder, permissions }, respond)
			syncPrompt()
		}

		let shown = false
		const showWindow = () => {
			if (shown) return
			shown = true
			if (WINDOW_MODE === "hidden") return
			if (WINDOW_MODE === "background") window.showInactive()
			else window.show()
		}

		/** The intro's cover is up: a window that waited for it shows, and a key pressed now skips it. */
		const startedIntro = () => {
			showWindow()
			if (overlay?._tag === "Intro") overlayView.webContents.focus()
		}

		/** Opens the palette; the same shortcut again closes it. */
		const openPalette = (mode: PaletteMode) =>
			overlay?._tag === "Palette" && overlay.mode === mode
				? closeOverlay()
				: openOverlay(Overlay.cases.Palette.make({ mode }))

		/** The find bar's fields, without its tag, to make a changed copy of it. */
		const overlayFind = ({ request, searched, matches, active }: Overlay & { _tag: "Find" }) => ({
			request,
			searched,
			matches,
			active,
		})

		/** The page of a tab that has one: asleep, or closed since, it has none. */
		const pageOf = (id: TabId) => {
			const open = tabs.get(id)
			return open === undefined ? undefined : live(open)
		}

		/**
		 * Opens the find bar over the active tab, or, open already, gives its field the keyboard again with
		 * its text selected. Opened, the bar searches again for what it last had in its field.
		 */
		const openFind = () => {
			const id = profile.activeTabId
			if (id === null) return
			findRequests += 1
			if (overlay?._tag === "Find") {
				overlay = Overlay.cases.Find.make({ ...overlayFind(overlay), request: findRequests })
				overlayView.webContents.focus()
				return publish()
			}
			openOverlay(
				Overlay.cases.Find.make({ request: findRequests, searched: false, matches: 0, active: 0 }),
			)
			finding = { tab: id, text: "", requestId: -1 }
		}

		/**
		 * Searches the find bar's page for `text`. The text it last searched for steps to the next match
		 * (or the one before), and new text starts a new search from the selection. Empty text clears it.
		 */
		const findInPage = (text: string, forward: boolean) => {
			if (overlay?._tag !== "Find" || finding === null) return
			const contents = pageOf(finding.tab)
			if (contents === undefined) return
			if (text === "") {
				contents.stopFindInPage("clearSelection")
				finding = { tab: finding.tab, text: "", requestId: -1 }
				overlay = Overlay.cases.Find.make({
					request: overlay.request,
					searched: false,
					matches: 0,
					active: 0,
				})
				return publish()
			}
			const requestId = contents.findInPage(text, { forward, findNext: text !== finding.text })
			finding = { tab: finding.tab, text, requestId }
		}

		/** ⌘G and ⇧⌘G: the next or previous match, or the find bar when there is nothing to step through. */
		const findAgain = (forward: boolean) =>
			overlay?._tag === "Find" && finding !== null && finding.text !== ""
				? findInPage(finding.text, forward)
				: openFind()

		/** Chromium counted the matches of a search; only the find bar's latest search is shown. */
		const foundInPage = (id: TabId, result: Electron.Result) => {
			if (overlay?._tag !== "Find" || finding?.tab !== id || result.requestId !== finding.requestId)
				return
			overlay = Overlay.cases.Find.make({
				request: overlay.request,
				searched: true,
				matches: result.matches,
				active: result.activeMatchOrdinal,
			})
			publish()
		}

		/** Ends the find bar's search: the highlights go, and the match it was on stays selected, as in Chrome. */
		const stopFinding = () => {
			const contents = finding === null ? undefined : pageOf(finding.tab)
			finding = null
			contents?.stopFindInPage("keepSelection")
		}

		/** Opens the theme editor by the sidebar's foot, or closes it when it is open. */
		const toggleThemeEditor = () =>
			overlay?._tag === "ThemeEditor" ? closeOverlay() : openOverlay(Overlay.cases.ThemeEditor.make({}))

		const saveThemes = () => {
			themesSave.restart(
				THEME_SAVE_DELAY_MS,
				Effect.suspend(() => storage.write(themesFile, savedThemes.write(themes))),
			)
		}

		/**
		 * The themes changed. What the window shows is the active profile's theme, so a preset's edited
		 * copy, or the default after its theme was deleted, is the profile's theme from now on.
		 */
		const changeThemes = (next: SavedThemes) => {
			themes = next
			saveThemes()
			if (profile.themeId !== themes.themeId) {
				profile.themeId = themes.themeId
				saveProfiles()
			}
			publish()
		}

		/** Puts `next` on screen as the active profile, in its own theme. */
		const showProfile = (next: Profile) => {
			profile = next
			themes = normalize({ ...themes, themeId: next.themeId })
			saveThemes()
			saveProfiles()
		}

		/** An edited preset is saved as a copy under a new id. */
		const newThemeId = (): ThemeId => ThemeIdSchema.make(`custom-${Date.now().toString(36)}`)

		const notify = (message: string, detail: string) =>
			Effect.promise(() => dialog.showMessageBox(window, { type: "info", message, detail }))

		/**
		 * Links the `bark` this app carries into `/usr/local/bin`, then says how to give it to an agent, with
		 * a button that copies the MCP command. A Bark run from this workspace has none to link.
		 */
		const installCommandLineTool = () =>
			void runFork(
				Effect.gen(function* () {
					if (!app.isPackaged)
						return yield* notify(
							"The bark command comes with the installed app",
							"In this workspace, run it with “bun apps/cli/src/main.ts” or build it with “bun run build” in apps/cli.",
						)
					yield* commandLineTool.install(join(process.resourcesPath, "bark"))
					const { response } = yield* Effect.promise(() =>
						dialog.showMessageBox(window, {
							type: "info",
							message: "The bark command line tool is installed",
							detail: `It is at ${CLI_LINK}. “bark --help” lists what it does. To give Claude Code Bark's tools, run:\n\n${MCP_ADD_COMMAND}`,
							buttons: ["Copy MCP Command", "Done"],
							defaultId: 0,
							cancelId: 1,
						}),
					)
					if (response === 0) clipboard.writeText(MCP_ADD_COMMAND)
				}).pipe(
					Effect.catchTags({
						CliInstallCancelled: () => Effect.void,
						CliInstallFailed: ({ message }) =>
							Effect.promise(() =>
								dialog.showMessageBox(window, {
									type: "warning",
									message: "The bark command line tool was not installed",
									detail: message,
								}),
							),
					}),
				),
			)

		/** Arc's themes in the file, or none when it is missing or is not Arc's sidebar. */
		const arcThemesIn = (file: string) =>
			storage
				.read(file)
				.pipe(Effect.map((text) => (text === undefined ? Option.none() : arcThemes(text))))

		/** The `StorableSidebar.json` the user picks, copied from a Mac that has Arc; none when they cancel. */
		const pickArcSidebar = Effect.promise(() =>
			dialog.showOpenDialog(window, {
				title: "Import Themes from Arc",
				message:
					"Arc isn't installed here. Choose Arc's StorableSidebar.json, from ~/Library/Application Support/Arc on a Mac that has it.",
				buttonLabel: "Import",
				properties: ["openFile"],
				filters: [{ name: "Arc sidebar", extensions: ["json"] }],
			}),
		).pipe(Effect.map((picked) => (picked.canceled ? undefined : picked.filePaths[0])))

		/**
		 * Imports the themes of Arc's spaces from Arc's own files on this Mac. Without Arc here, the user can
		 * pick a `StorableSidebar.json` copied from another Mac. Importing again replaces those themes.
		 */
		const importArcThemes = Effect.gen(function* () {
			let found = yield* arcThemesIn(arcSidebarFile())
			if (Option.isNone(found)) {
				const file = yield* pickArcSidebar
				if (file === undefined) return
				found = yield* arcThemesIn(file)
				if (Option.isNone(found)) {
					return yield* notify(
						"That isn't Arc's sidebar file",
						"Choose StorableSidebar.json from ~/Library/Application Support/Arc.",
					)
				}
			}
			if (found.value.length === 0) {
				return yield* notify("No themes to import", "None of your Arc spaces has a theme.")
			}
			if (overlay?._tag !== "ThemeEditor") openOverlay(Overlay.cases.ThemeEditor.make({}))
			changeThemes(addThemes(themes, found.value))
		}).pipe(Effect.asVoid, Effect.withSpan("Browser.importArcThemes"))

		/**
		 * Peeks at the downloads, or shows them all. A peek opens only over nothing else, so hovering the
		 * bucket never takes the place of the palette or a popover; showing them all again closes them.
		 */
		const openDownloads = (anchor: Rect | null, expanded: boolean) => {
			const open = overlay?._tag === "Downloads" ? overlay : null
			if (!expanded) {
				if (overlay === null) openOverlay(Overlay.cases.Downloads.make({ anchor, expanded }), false)
				return
			}
			if (open?.expanded === true) return closeOverlay()
			openOverlay(Overlay.cases.Downloads.make({ anchor: anchor ?? open?.anchor ?? null, expanded }))
		}

		/** Opens the site controls under their button, when there is a site to control. */
		const openSiteControls = (anchor: Rect) =>
			overlay?._tag === "SiteControls" || active() === undefined
				? closeOverlay()
				: openOverlay(Overlay.cases.SiteControls.make({ anchor }))

		/**
		 * Closes the tab, from the sidebar or the menu, or once its WebContents is already gone: the page
		 * called `window.close()`, and both its own `destroyed` and the extensions' `removeTab` say so.
		 * Only the first call for a tab does anything, and nothing is closed twice. While the window
		 * closes, its tabs go with it and stay as they were saved.
		 */
		/** Tabs closing once their page has run its `beforeunload`, each with the deadline that closes it anyway. */
		const unloading = new Map<TabId, ReturnType<typeof setTimeout>>()

		/**
		 * Closes the tab as a person closing it does: its page may first ask to stay ("Leave site?"), so the
		 * close goes through Chromium, which destroys the page once it may go, and its `destroyed` closes the
		 * tab. A sleeping tab has no page to ask; a page that has not answered in a moment is closed anyway,
		 * as Chrome closes a page that hangs.
		 */
		const closeAsking = (id: TabId) => {
			const open = tabs.get(id)
			if (open === undefined || unloading.has(id)) return
			const contents = live(open)
			if (contents === undefined) return close(id)
			unloading.set(
				id,
				setTimeout(() => {
					unloading.delete(id)
					close(id)
				}, UNLOAD_DEADLINE_MS),
			)
			contents.close({ waitForBeforeUnload: true })
		}

		/** Asks whether to leave a page whose `beforeunload` wants to stay; `true` to leave. */
		const askToLeave = () =>
			dialog.showMessageBoxSync(window, {
				type: "question",
				message: "Leave this site?",
				detail: "Changes you made may not be saved.",
				buttons: ["Leave", "Stay"],
				defaultId: 0,
				cancelId: 1,
			}) === 0

		/** Sets what is wrong with the tab's page, and lays the tabs out again so the UI's page shows for it. */
		const setProblem = (open: OpenTab, problem: PageProblem | null) => {
			if (open.problem === null && problem === null) return
			open.problem = problem
			layout()
			publish()
		}

		const close = (id: TabId, reopenable = !actingForAgent) => {
			if (tearingDown()) return
			const open = tabs.get(id)
			if (open === undefined) return
			clearTimeout(unloading.get(id))
			unloading.delete(id)
			// Out of the map first: the extensions' `removeTab` below calls back into this.
			tabs.delete(id)
			const owner = open.profile
			const place = placeInZone(owner.order, id)
			if (reopenable && place !== undefined) {
				owner.closed = withClosed(owner.closed, {
					...place,
					url: urlOf(open),
					title: titleOf(open),
					favicon: open.favicon,
					history: historyOf(open),
				})
			}
			const wasActive = owner.activeTabId === id
			const split = owner.splits.find((each) => each.tabs.includes(id))
			const after = withoutTab(owner.order, owner.activeTabId, id)
			owner.order = after.order
			leaveSplit(owner, id)
			settlePinned(owner)
			// A pane closing focuses the pane beside it, as in Arc, rather than the next row.
			const neighbours = split?.tabs.filter((tab) => tab !== id) ?? []
			const nextActive =
				neighbours[Math.min(split?.tabs.indexOf(id) ?? 0, neighbours.length - 1)] ?? after.activeTabId
			if (isDriven(id)) agent = { ...agent, driving: agent.driving.filter((each) => each !== id) }
			openers.delete(id)
			// A dragged tab that closes takes the page's drop targets with it: its `dragend` may never come.
			if (overlay?._tag === "SplitDrop" && overlay.tab === id) endTabDrag()
			closePage(open)
			// Peek goes with the tab it floats over.
			if (peek?.opener === id && overlay?._tag === "Peek") closeOverlay()
			if (wasActive) {
				owner.activeTabId = null
				// Another profile's tab closing picks its next tab without putting that profile on screen.
				if (nextActive !== null && owner === profile) select(nextActive)
				else if (nextActive !== null) owner.activeTabId = nextActive
				// With no tab left there is no site to control, and no page to find in.
				else if (owner === profile && (overlay?._tag === "SiteControls" || overlay?._tag === "Find"))
					closeOverlay()
			} else if (owner === profile) layout()
			syncPrompt()
			publish()
		}

		/** The page's menu; `pageOwner` is the profile of a page that is no tab's (Peek's, a Little Arc's). */
		const contextMenu = (
			contents: Electron.WebContents,
			params: Electron.ContextMenuParams,
			pageOwner?: Profile,
		) => {
			const contentsTab = tabIdOf(contents)
			const owner =
				pageOwner ??
				(contentsTab === undefined ? undefined : tabs.get(contentsTab)?.profile) ??
				profile
			const items: Array<MenuItemConstructorOptions> = []
			if (params.linkURL !== "") {
				items.push(
					{
						label: "Open Link in New Tab",
						click: () => openTab(owner, params.linkURL, false, "Today"),
					},
					{ type: "separator" },
				)
			}
			if (params.mediaType === "image" && params.hasImageContents) {
				items.push(
					{ label: "Copy Image", click: () => contents.copyImageAt(params.x, params.y) },
					{ label: "Copy Image Address", click: () => clipboard.writeText(params.srcURL) },
					{ type: "separator" },
				)
			}
			// A misspelled word where it can be changed: Chromium's guesses for it, and the dictionary.
			if (params.isEditable && params.misspelledWord !== "") {
				const guesses = params.dictionarySuggestions.slice(0, 5)
				items.push(
					...(guesses.length === 0
						? [{ label: "No Guesses Found", enabled: false }]
						: guesses.map((guess) => ({
								label: guess,
								click: () => contents.replaceMisspelling(guess),
							}))),
					{
						label: "Learn Spelling",
						click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
					},
					{ type: "separator" },
				)
			}
			if (params.isEditable) {
				items.push({ role: "cut" }, { role: "copy" }, { role: "paste" }, { type: "separator" })
			} else if (params.selectionText !== "") {
				items.push({ role: "copy" }, { type: "separator" })
			}
			items.push(
				{
					label: "Back",
					enabled: contents.navigationHistory.canGoBack(),
					click: () => contents.navigationHistory.goBack(),
				},
				{
					label: "Forward",
					enabled: contents.navigationHistory.canGoForward(),
					click: () => contents.navigationHistory.goForward(),
				},
				{ label: "Reload", click: () => contents.reload() },
			)
			const fromExtensions = owner.extensions.getContextMenuItems(contents, params)
			const menu = Menu.buildFromTemplate(items)
			if (fromExtensions.length > 0) {
				menu.append(new MenuItem({ type: "separator" }))
				for (const item of fromExtensions) menu.append(item)
			}
			menu.append(new MenuItem({ type: "separator" }))
			menu.append(
				new MenuItem({
					label: "Inspect Element",
					click: () => contents.inspectElement(params.x, params.y),
				}),
			)
			menu.popup()
		}

		/**
		 * Asks which one to use with a menu at the pointer, as Chrome's choosers ask for a screen or a device:
		 * resolves to the chosen one's id, or `null` when the menu is dismissed. A section with nothing to
		 * choose says so, rather than the request failing unseen.
		 */
		const choose = (sections: ReadonlyArray<ChooserSection>): Promise<string | null> =>
			new Promise((resolve) => {
				let settled = false
				const answer = (id: string | null) => {
					if (settled) return
					settled = true
					resolve(id)
				}
				const template = sections.flatMap(
					({ title, choices }, index): ReadonlyArray<MenuItemConstructorOptions> => [
						...(index === 0 ? [] : [{ type: "separator" as const }]),
						{ label: title, enabled: false },
						...(choices.length === 0
							? [{ label: "None Found", enabled: false }]
							: choices.map(({ id, label }) => ({
									label: label === "" ? "Untitled" : label,
									click: () => answer(id),
								}))),
					],
				)
				// The menu closes before its item's click arrives, so a dismissal is only known a moment later.
				Menu.buildFromTemplate([...template]).popup({
					window,
					callback: () => setTimeout(() => answer(null), 100),
				})
			})

		/** Who asks to connect a device, as a chooser names them: the frame's host, or "This page". */
		const askerOf = (url: string | undefined) =>
			url !== undefined && URL.canParse(url) && new URL(url).host !== ""
				? new URL(url).host
				: "This page"

		/**
		 * What a page shares when it asks to share the screen and the system has no picker of its own: a
		 * screen or a window chosen from a menu, or nothing when the menu is dismissed. System audio comes
		 * along where Chromium can capture it (Windows); elsewhere the page gets the picture alone.
		 */
		const pickDisplayMedia = async (audioRequested: boolean): Promise<Streams | null> => {
			const sources = await desktopCapturer.getSources({
				types: ["screen", "window"],
				thumbnailSize: { width: 0, height: 0 },
			})
			const asChoice = ({ id, name }: { id: string; name: string }) => ({ id, label: name })
			const screens = sources.filter((source) => source.id.startsWith("screen:"))
			const windows = sources.filter((source) => !source.id.startsWith("screen:"))
			const chosen = await choose([
				{ title: "Share Your Screen", choices: screens.map(asChoice) },
				...(windows.length === 0
					? []
					: [{ title: "Share a Window", choices: windows.map(asChoice) }]),
			])
			const video = sources.find((source) => source.id === chosen)
			if (video === undefined) return null
			return audioRequested && process.platform === "win32" ? { video, audio: "loopback" } : { video }
		}

		/**
		 * A page's Web Bluetooth request. Chromium reports the devices it finds as it scans, over and over,
		 * and Electron cancels a request nobody handles (or takes the first device, for one that is handled
		 * without choosing). So the scan runs a moment, then the devices found are offered in a menu, and the
		 * answer goes to the latest callback, the one Chromium waits on.
		 */
		const chooseBluetoothDevices = (contents: Electron.WebContents) => {
			let phase: "Idle" | "Scanning" | "Choosing" = "Idle"
			let found: ReadonlyArray<BluetoothDevice> = []
			let respond: (deviceId: string) => void = () => undefined
			contents.on("select-bluetooth-device", (event, devices, callback) => {
				event.preventDefault()
				found = devices
				respond = callback
				if (phase !== "Idle") return
				phase = "Scanning"
				setTimeout(() => {
					if (contents.isDestroyed()) return
					phase = "Choosing"
					const asker = askerOf(contents.getURL())
					choose([
						{
							title: `${asker} wants to pair with a Bluetooth device`,
							choices: found.map(({ deviceId, deviceName }) => ({
								id: deviceId,
								label: deviceName,
							})),
						},
					]).then(
						(id) => {
							phase = "Idle"
							respond(id ?? "")
						},
						() => {
							phase = "Idle"
							respond("")
						},
					)
				}, BLUETOOTH_SCAN_MS)
			})
		}

		const savePermissions = (next: ReadonlyArray<Decision>, owner = profile) => {
			owner.decisions = next
			write(sitePermissionsFile(owner), encodeDecisions(next))
			// A request waiting on what was just decided has its answer.
			settlePrompts()
			publish()
		}

		/** The tab's page for an agent, woken first if the tab sleeps: an agent's tab is one in use. */
		const contentsOf = (id: TabId) => {
			const open = tabs.get(id)
			if (open === undefined) return undefined
			return live(open) ?? wake(open).webContents
		}
		/** The profile a tab's page belongs to: its permissions and data are that profile's. */
		const ownerOf = (contents: Electron.WebContents) => {
			const id = tabIdOf(contents)
			return (id === undefined ? undefined : tabs.get(id)?.profile) ?? profile
		}

		const setSitePermission = (
			permission: SitePermission,
			setting: PermissionSetting,
			contents = active(),
		) => {
			const origin = contents === undefined ? null : originOf(contents.getURL())
			if (contents === undefined || origin === null) return
			const owner = ownerOf(contents)
			savePermissions(withSetting(owner.decisions, origin, permission, setting), owner)
		}

		const zoomSite = (direction: ZoomDirection, contents = active()) => {
			if (contents === undefined) return
			contents.setZoomFactor(zoomed(Math.round(contents.getZoomFactor() * 100), direction) / 100)
			publish()
		}

		const setSiteMuted = (contents: Electron.WebContents, muted: boolean) => {
			contents.setAudioMuted(muted)
			publish()
		}

		const toggleSiteMuted = () => {
			const contents = active()
			if (contents !== undefined) setSiteMuted(contents, !contents.isAudioMuted())
		}

		const toggleTabMuted = (id: TabId) => {
			const open = tabs.get(id)
			const contents = open === undefined ? undefined : live(open)
			if (contents !== undefined) setSiteMuted(contents, !contents.isAudioMuted())
		}

		/**
		 * One of the media player's buttons, through the handler the page gave its Media Session for it.
		 * Without one, play and pause go both to the preload, for media elements it saw play outside the
		 * document (`new Audio()`), and to the elements in every frame, for media in another site's frame.
		 */
		const controlMedia = (id: TabId, action: MediaAction) => {
			const open = tabs.get(id)
			const contents = open === undefined ? undefined : live(open)
			if (open === undefined || contents === undefined) return
			const media = open.media
			const handled = Match.value(action).pipe(
				Match.when("Play", () => media?.canPlay === true),
				Match.when("Pause", () => media?.canPause === true),
				Match.when("PreviousTrack", () => media?.canPrevious === true),
				Match.when("NextTrack", () => media?.canNext === true),
				Match.exhaustive,
			)
			if (handled) return contents.send(Channel.mediaAction, action)
			Match.value(action).pipe(
				Match.whenOr("Play", "Pause", () => {
					if (media !== null) contents.send(Channel.mediaAction, action)
				}),
				Match.whenOr("PreviousTrack", "NextTrack", () => undefined),
				Match.exhaustive,
			)
			Match.value(action).pipe(
				Match.when("Play", () => void runFork(playMedia(contents, media === null))),
				Match.when("Pause", () => void runFork(pauseMedia(contents))),
				Match.whenOr("PreviousTrack", "NextTrack", () => undefined),
				Match.exhaustive,
			)
		}

		/**
		 * The media player's close button: pauses what the tab plays and forgets it was heard, so the player
		 * goes until the page makes sound again.
		 */
		const dismissMedia = (id: TabId) => {
			const open = tabs.get(id)
			if (open === undefined) return
			controlMedia(id, "Pause")
			open.heardAt = null
			publish()
		}

		/** Runs a boost's script in a frame; a frame that went or refuses it (a PDF, an error page) is skipped. */
		const runInFrame = (frame: Electron.WebFrameMain, code: string) =>
			frame.isDestroyed() ? Promise.resolve() : frame.executeJavaScript(code).then(() => undefined)

		/** Puts the boost's CSS on a frame's page; with `ready`, its document is ready and its JS runs too. */
		const applyBoost = (owner: Profile, frame: Electron.WebFrameMain, ready: boolean) => {
			if (frame.isDestroyed()) return
			const boost = boostFor(owner.boosts, frame.url)
			runInFrame(frame, applyCssScript(boostCss(boost))).catch(() => undefined)
			const js = jsOf(boost)
			if (!ready || js === "") return
			// JS that does not parse fails the whole script before it can say so: the page's console hears it.
			runInFrame(frame, runJsScript(js)).catch((error: unknown) =>
				runInFrame(frame, `console.error(${JSON.stringify(`Bark boost: ${String(error)}`)})`).catch(
					() => undefined,
				),
			)
		}

		/**
		 * A frame of a boosted site has a new document: its CSS goes on now, so the page does not show
		 * without it first, and again with its JS once the document is ready, in case the page replaced the
		 * sheets meanwhile.
		 */
		const boostFrame = (owner: Profile, frame: Electron.WebFrameMain) => {
			applyBoost(owner, frame, false)
			frame.once("dom-ready", () => applyBoost(owner, frame, true))
		}

		/** The JS a boost runs, which is none while it is off. */
		const jsOf = (boost: Boost | undefined) => (boost?.enabled === true ? boost.js.trim() : "")

		/**
		 * Saves the profile's boosts and puts their CSS as it is now on every frame of its open pages whose
		 * boost changed. A page with a frame whose JS changed reloads when it is on screen, as JS already run
		 * cannot be taken back; the others run the new JS on their next load.
		 */
		const changeBoosts = (owner: Profile, next: ReadonlyArray<Boost>) => {
			const before = owner.boosts
			owner.boosts = next
			write(boostsFile(owner), savedBoosts.write(next))
			const shown = active()
			for (const open of tabs.values()) {
				const contents = open.profile === owner ? live(open) : undefined
				if (contents === undefined) continue
				let reload = false
				for (const frame of contents.mainFrame.framesInSubtree) {
					const was = boostFor(before, frame.url)
					const is = boostFor(next, frame.url)
					if (boostCss(was) !== boostCss(is)) {
						runInFrame(frame, applyCssScript(boostCss(is))).catch(() => undefined)
					}
					if (jsOf(was) !== jsOf(is)) reload = true
				}
				if (reload && contents === shown) contents.reload()
			}
			publish()
		}

		/** Replaces the boost with its id, or adds it. */
		const saveBoost = (boost: Boost, owner: Profile) =>
			changeBoosts(owner, withBoost(owner.boosts, boost))

		/** Makes the change to the boost as the profile has it now. */
		const changeBoost = (id: BoostId, change: BoostChange, owner: Profile) => {
			const boost = owner.boosts.find((each) => each.id === id)
			if (boost !== undefined) saveBoost(changedBoost(boost, change), owner)
		}

		const deleteBoost = (id: BoostId, owner: Profile) => {
			if (owner.boosts.some((each) => each.id === id))
				changeBoosts(owner, withoutBoost(owner.boosts, id))
		}

		/** The profile's boost for exactly `host`, or a new one for it that is not saved yet. */
		const boostForHost = (host: string, owner: Profile) =>
			owner.boosts.find((each) => each.host === host) ??
			emptyBoost(BoostId.make(randomUUID().slice(0, 8)), host)

		/** The boost the page's site has, or a new one for it; none for a page without a site. */
		const boostOfPage = (contents: Electron.WebContents) => {
			const url = contents.getURL()
			const host = boostHostOf(url)
			if (host === null) return undefined
			const owner = ownerOf(contents)
			return boostFor(owner.boosts, url) ?? boostForHost(host, owner)
		}

		/** Makes a boost for the active tab's site, unless the site already has one. */
		const createBoost = () => {
			const contents = active()
			if (contents === undefined) return
			const boost = boostOfPage(contents)
			if (boost !== undefined) saveBoost(boost, ownerOf(contents))
		}

		/** The pages Zap is picking on, so asking again while it picks does not start a second picker. */
		const zapping = new Set<number>()

		/**
		 * Waits until the page leaves the document the picker is on, or goes: a script whose document is
		 * gone never answers, so the pick is raced against this.
		 */
		const leaves = (contents: Electron.WebContents) =>
			Effect.callback<Option.Option<string>>((resume) => {
				const left = () => resume(Effect.succeed(Option.none()))
				// A link to a part of the page, or a single-page app changing its URL, keeps the document.
				const navigated = ({
					isMainFrame,
					isSameDocument,
				}: Electron.WebContentsDidStartNavigationEventParams) => {
					if (isMainFrame && !isSameDocument) left()
				}
				contents.on("did-start-navigation", navigated)
				contents.once("destroyed", left)
				contents.once("render-process-gone", left)
				return Effect.sync(() => {
					contents.off("did-start-navigation", navigated)
					contents.off("destroyed", left)
					contents.off("render-process-gone", left)
				})
			})

		/**
		 * Arc's Zap: the site controls close, and each element the user clicks on the active tab hides and
		 * is saved to the site's boost, which is turned on to show it, one after another, until Escape or
		 * the page navigates or goes.
		 */
		const zapElements = Effect.gen(function* () {
			const contents = active()
			if (contents === undefined || boostHostOf(contents.getURL()) === null || zapping.has(contents.id))
				return
			closeOverlay()
			contents.focus()
			zapping.add(contents.id)
			yield* Effect.gen(function* () {
				while (!contents.isDestroyed()) {
					// BOUNDARY: what the picker resolved with, a selector or `null` once the user is done.
					const pick = Effect.tryPromise(() =>
						contents.executeJavaScriptInIsolatedWorld(ZAP_WORLD, [{ code: PICK_SCRIPT }]),
					).pipe(
						Effect.map(decodePicked),
						Effect.orElseSucceed(() => Option.none<string>()),
					)
					const picked = yield* Effect.raceFirst(pick, leaves(contents))
					if (Option.isNone(picked) || picked.value === "" || contents.isDestroyed()) return
					const boost = boostOfPage(contents)
					if (boost === undefined) return
					saveBoost({ ...withZap(boost, picked.value), enabled: true }, ownerOf(contents))
				}
			}).pipe(Effect.ensuring(Effect.sync(() => zapping.delete(contents.id))))
		}).pipe(Effect.withSpan("Browser.zapElements"))

		/** Clears the site's cookies and storage in its profile, then reloads it as a fresh visitor. */
		const clearSiteData = (contents: Electron.WebContents) =>
			Effect.suspend(() => {
				const origin = originOf(contents.getURL())
				if (origin === null) return Effect.void
				return Effect.promise(() => ownerOf(contents).session.clearStorageData({ origin })).pipe(
					Effect.andThen(
						Effect.sync(() => {
							// The tab may have closed while its data was cleared.
							if (!contents.isDestroyed()) contents.reload()
						}),
					),
				)
			})

		/** The macOS share sheet for the page's URL, where the button that asked for it was. */
		const shareSite = (x: number, y: number) => {
			const contents = active()
			if (contents === undefined) return
			closeOverlay()
			new ShareMenu({ urls: [contents.getURL()] }).popup({ window, x, y })
		}

		/** A picture of the page as it shows now: on the clipboard, and as a PNG in Downloads. */
		const captureSite = Effect.gen(function* () {
			const contents = active()
			if (contents === undefined) return false
			const image = yield* Effect.promise(() => contents.capturePage())
			if (image.isEmpty()) return false
			const png = image.toPNG()
			const copy = new ClipboardItem({
				"image/png": new Blob([new Uint8Array(png)], { type: "image/png" }),
			})
			// A clipboard that refuses the picture does not keep it from Downloads.
			yield* Effect.ignore(Effect.tryPromise(() => clipboard.write([copy])))
			const taken = new Date().toLocaleString("sv-SE").replaceAll(":", ".").replace(" ", " at ")
			const file = join(app.getPath("downloads"), `Bark Screenshot ${taken}.png`)
			if (yield* storage.write(file, png)) downloads.addFile(file)
			return true
		}).pipe(Effect.withSpan("Browser.captureSite"))

		const setExtensionPinned = (id: string, pin: boolean) => {
			const { pinned } = profile
			profile.pinned = new Set(pin ? [...pinned, id] : [...pinned].filter((each) => each !== id))
			write(pinnedExtensionsFile(profile), savedPinnedExtensions.write(profile.pinned))
			publish()
		}

		const toggleExtensionPinned = (id: string) => setExtensionPinned(id, !profile.pinned.has(id))

		/**
		 * The rest of the site controls, from the popover's "…": what is too rare or too final for a row.
		 * Picking one closes the popover, since most of them reload the page under it.
		 */
		const siteMenu = (x: number, y: number) => {
			const contents = active()
			if (contents === undefined) return
			const url = contents.getURL()
			const origin = originOf(url)
			const item = (
				label: string,
				enabled: boolean,
				click: () => void,
			): MenuItemConstructorOptions => ({
				label,
				enabled,
				click: () => {
					closeOverlay()
					click()
				},
			})
			Menu.buildFromTemplate([
				item("Clear Cookies and Site Data", origin !== null, () => {
					runFork(clearSiteData(contents))
				}),
				item(
					"Reset Permissions for This Site",
					profile.decisions.some((each) => each.origin === origin),
					() => {
						if (origin !== null) savePermissions(withoutOrigin(profile.decisions, origin))
					},
				),
				{ type: "separator" },
				item("Actual Size", Math.round(contents.getZoomFactor() * 100) !== 100, () =>
					zoomSite("Reset"),
				),
				item("Reload Without Cache", true, () => contents.reloadIgnoringCache()),
				{ type: "separator" },
				item("View Page Source", origin !== null, () => {
					openTab(profile, `view-source:${url}`, true, "Today")
				}),
			]).popup({ window, x, y })
		}

		/** The tab's own menu, from a right click in the sidebar: where it lives, and the usual actions. */
		const tabMenu = (id: TabId) => {
			const placed = placeOf(id)
			const open = tabs.get(id)
			if (placed === undefined || open === undefined) return
			const toggle = (zone: TabZone) => move(id, placed.zone === zone ? "Today" : zone, Infinity)
			// A tab cannot change sessions, so moving it opens its page in the other profile and closes it here.
			const others = profiles.filter((each) => each !== open.profile)
			const moveTo: Array<MenuItemConstructorOptions> =
				others.length === 0
					? []
					: [
							{
								label: "Move to Profile",
								submenu: others.map((other) => ({
									label: other.name,
									click: () => {
										openTab(other, urlOf(open), true, "Today")
										// Moved, not closed: ⇧⌘T would bring it back twice.
										close(id, false)
									},
								})),
							},
						]
			const tree = open.profile.pinnedTree
			const inFolder = placed.zone === "Pinned" ? (parentOf(tree, id) ?? null) : null
			const folderItems: Array<MenuItemConstructorOptions> = [
				{
					label: "Add to New Folder",
					click: () => {
						// A Pinned tab's new folder takes its place; any other's goes at the top of Pinned.
						const parent = placed.zone === "Pinned" ? (parentOf(tree, id) ?? null) : null
						const siblings = parent === null ? tree : (findFolder(tree, parent)?.children ?? [])
						const at = siblings.findIndex((node) => node.id === id)
						createFolder(open.profile, parent, Math.max(0, at), splitWith(id)?.tabs ?? [id])
					},
				},
				...(foldersOf(tree).length === 0
					? []
					: [
							{
								label: "Move to Folder",
								submenu: foldersOf(tree).map((folder): MenuItemConstructorOptions => ({
									label: folderPath(tree, folder.id),
									type: "checkbox",
									checked: folder.id === inFolder,
									click: () => {
										if (folder.id !== inFolder) movePinnedTab(id, folder.id, Infinity)
									},
								})),
							},
						]),
				...(inFolder === null
					? []
					: [
							{
								label: "Remove from Folder",
								click: () => {
									// It goes just after the outermost folder it was in, at the top of Pinned.
									let outer: FolderId = inFolder
									for (
										let up = parentOf(tree, outer);
										up !== null && up !== undefined;
										up = parentOf(tree, up)
									)
										outer = up
									movePinnedTab(id, null, tree.findIndex((node) => node.id === outer) + 1)
								},
							},
						]),
			]
			// Split View: beside the page on screen, or apart again. Favorites stay out of splits.
			const split = splitWith(id)
			const anchor = profile.activeTabId
			const splittable =
				open.profile === profile &&
				placed.zone !== "Favorite" &&
				anchor !== null &&
				!isShown(id) &&
				placeOf(anchor)?.zone !== "Favorite" &&
				shownIdsOf(profile).length < MAX_SPLIT_TABS
			const splitItems: Array<MenuItemConstructorOptions> = [
				...(splittable
					? [{ label: "Open in Split View", click: () => splitWithTab(id, "Right") }]
					: []),
				...(split === undefined
					? []
					: [{ label: "Separate Split View", click: () => separateSplit(open.profile, split.id) }]),
			]
			Menu.buildFromTemplate([
				{
					label: placed.zone === "Favorite" ? "Remove from Favorites" : "Add to Favorites",
					click: () => toggle("Favorite"),
				},
				{
					label: placed.zone === "Pinned" ? "Unpin Tab" : "Pin Tab",
					click: () => toggle("Pinned"),
				},
				...folderItems,
				{ type: "separator" },
				{ label: "Copy Link", click: () => clipboard.writeText(urlOf(open)) },
				{
					label: "Duplicate",
					click: () => openTab(open.profile, urlOf(open), true, "Today"),
				},
				...moveTo,
				...(splitItems.length === 0 ? [] : [{ type: "separator" as const }, ...splitItems]),
				{ type: "separator" },
				{ label: "Close Tab", click: () => closeAsking(id) },
			]).popup({ window })
		}

		const historySave = yield* makeTimer

		/**
		 * Writes each profile's history that changed since it was last written. `flush` is how, as for the
		 * tabs (`save`).
		 */
		const saveHistory = (flush: (file: string, text: string) => void = write) => {
			historySave.cancel()
			for (const each of profiles) {
				if (!each.historyChanged) continue
				each.historyChanged = false
				flush(join(each.dir, savedHistory.name), savedHistory.write(each.history))
			}
		}

		const changeHistory = (owner: Profile, history: ReadonlyArray<HistoryEntry>) => {
			if (history === owner.history) return
			owner.history = history
			owner.historyChanged = true
			// At most one write per delay: a page rewriting its URL all the time must not put it off forever.
			historySave.startIfIdle(
				HISTORY_SAVE_DELAY_MS,
				Effect.sync(() => saveHistory()),
			)
		}

		/**
		 * The tab's page went to `url` now, named `title` ("" until it names itself). A page that rewrote its
		 * address in place, as a map or a video's time does, takes the place of the visit before it.
		 */
		const remember = (open: OpenTab, url: string, title: string, inPage: boolean) => {
			const previous = open.visited
			const before = open.committed
			open.visited = url
			open.url = url
			open.committed = historyOf(open)
			// A rewrite in place keeps Back and Forward as they were; a new page within it (`pushState`, a
			// fragment) adds an entry, and going Back or Forward moves along them.
			const rewritten =
				inPage &&
				before !== null &&
				open.committed !== null &&
				before.index === open.committed.index &&
				before.entries.length === open.committed.entries.length
			const replacing = rewritten && previous !== null ? previous : undefined
			changeHistory(
				open.profile,
				recordVisit(open.profile.history, { url, title, favicon: null }, Date.now(), replacing),
			)
		}

		/**
		 * The page named itself, or showed its icon. An inline (`data:`) icon is left out: the history is
		 * written whole on every change, and those can be large.
		 */
		const describePage = (
			owner: Profile,
			page: { readonly url: string; readonly title: string; readonly favicon: string | null },
		) =>
			changeHistory(
				owner,
				describeVisit(owner.history, {
					...page,
					favicon: page.favicon?.startsWith("data:") === true ? null : page.favicon,
				}),
			)

		/**
		 * ⇧⌘T: brings back the profile's last closed tab, asleep where it was in its zone, and selects it,
		 * which wakes it with its Back and Forward as they were.
		 */
		const reopenClosedTab = () => {
			const closed = profile.closed.pop()
			if (closed === undefined) return
			const open = addTab(profile, closed.zone, closed)
			open.history = closed.history
			// A Pinned tab goes back beside the tab that was before it, in that tab's folder.
			profile.pinnedTree = removeNode(profile.pinnedTree, open.id).tree
			profile.order = moveTab(profile.order, open.id, closed.zone, closed.index, withZone)
			settlePinned(profile)
			select(open.id)
		}

		/**
		 * Puts a new tab of `owner`'s in `zone`, asleep: a new Today tab at the top of Today, as in Arc, and
		 * a restored or imported Favorite or Pinned tab at the end of its zone. `index` places it elsewhere:
		 * tabs restored at launch each go at the end, so they come back in the order they were saved.
		 */
		const addTab = (
			owner: Profile,
			zone: TabZone,
			page: SleepingTab,
			index = zone === "Today" ? 0 : Infinity,
		): OpenTab => {
			lastTabId += 1
			const id = TabId.make(String(lastTabId))
			const open: OpenTab = {
				id,
				profile: owner,
				view: null,
				contents: null,
				url: page.url,
				title: page.title ?? "",
				favicon: page.favicon ?? null,
				history: null,
				committed: null,
				visited: null,
				lastShown: Date.now(),
				heardAt: null,
				media: null,
				problem: null,
			}
			tabs.set(id, open)
			owner.order = moveTab([...owner.order, { id, zone }], id, zone, index, withZone)
			if (zone === "Pinned") settlePinned(owner)
			return open
		}

		/**
		 * Opens a tab of `owner`'s in `zone` and loads its page. Activated, it brings its profile on screen;
		 * so does a first tab of the profile on screen.
		 */
		const openTab = (owner: Profile, url: string, activate: boolean, zone: TabZone): OpenTab => {
			const open = addTab(owner, zone, { url })
			if (activate || (owner.activeTabId === null && owner === profile)) select(open.id)
			else {
				// Another profile's first tab is the one it shows when it comes on screen.
				owner.activeTabId ??= open.id
				wake(open)
				publish()
			}
			return open
		}

		/**
		 * Adds a saved or imported Favorite or Pinned tab asleep, with the title and icon it came with, until
		 * it is selected. The first tab of a profile with none is the one it shows, and wakes if it is on screen.
		 */
		const addSleepingTab = (owner: Profile, zone: TabZone, page: SleepingTab): TabId => {
			const open = addTab(owner, zone, page)
			if (owner.activeTabId === null && owner === profile) select(open.id)
			else {
				owner.activeTabId ??= open.id
				publish()
			}
			return open.id
		}

		/**
		 * The page asked for full screen. Electron makes the window full screen, but a tab's view keeps its
		 * place beside the sidebar, so the page is laid over the whole window, square, above the UI's view.
		 */
		const enterPageFullScreen = (open: OpenTab, view: WebContentsView) => {
			if (tearingDown() || !isShown(open.id)) return
			fullScreenTab = open.id
			view.setBorderRadius(0)
			window.contentView.addChildView(view)
			stackOverlay()
			if (!window.isFullScreen()) {
				fullScreenForPage = true
				window.setFullScreen(true)
			}
			layout()
		}

		const leavePageFullScreen = (id: TabId) => {
			if (fullScreenTab !== id) return
			fullScreenTab = null
			if (tearingDown()) return
			tabs.get(id)?.view?.setBorderRadius(10)
			if (fullScreenForPage && window.isFullScreen()) window.setFullScreen(false)
			fullScreenForPage = false
			layout()
		}

		/** Gives the tab its page and loads it: where it was, with its history, when it slept before. */
		const wake = (open: OpenTab): WebContentsView => {
			const view = new WebContentsView({
				webPreferences: { session: open.profile.session, sandbox: true, contextIsolation: true },
			})
			attach(open, view)
			const { history } = open
			open.history = null
			// Until its page commits, the history it wakes with is the one it closes with.
			if (history !== null) open.committed = history
			if (history === null) void view.webContents.loadURL(open.url)
			else void view.webContents.navigationHistory.restore(history)
			return view
		}

		/**
		 * Whether a link the tab opens in a new tab floats in Peek instead, as in Arc: a link from a Favorite
		 * or Pinned tab on screen to another site. A tab an agent drives opens its tabs as tabs.
		 */
		const peeks = (open: OpenTab, contents: Electron.WebContents, target: string) => {
			const zone = placeOf(open.id)?.zone
			return (
				(zone === "Favorite" || zone === "Pinned") &&
				open.profile === profile &&
				profile.activeTabId === open.id &&
				overlay === null &&
				!drivenOrOpenedByDriven(contents) &&
				!sameSite(contents.getURL(), target)
			)
		}

		/**
		 * Makes `view` the tab's page: the extensions learn of it, and the browser hears what it does. A
		 * woken tab's page is new; a page from Peek or a Little Arc is already loaded and keeps its history.
		 */
		const attach = (open: OpenTab, view: WebContentsView) => {
			const owner = open.profile
			view.setBorderRadius(10)
			const contents = view.webContents
			open.view = view
			open.contents = contents
			tabOfContents.set(contents.id, open.id)
			owner.adding = open.id
			owner.extensions.addTab(contents, window)
			owner.adding = null
			// Tell the extensions which tab is still active, since `addTab` told them otherwise.
			const current = owner.activeTabId === null ? undefined : tabs.get(owner.activeTabId)?.view
			if (current !== undefined && current !== null && current !== view) {
				owner.extensions.selectTab(current.webContents)
			}

			// A page from Peek or a Little Arc was visited before it was a tab's.
			if (contents.getURL() !== "") remember(open, contents.getURL(), contents.getTitle(), false)

			contents.on("did-start-loading", publish)
			contents.on("did-stop-loading", publish)
			contents.on("page-title-updated", (_event, title, explicitSet) => {
				open.title = title
				// A title Chromium made up from the address is not the page's name.
				if (explicitSet) describePage(owner, { url: contents.getURL(), title, favicon: null })
				publish()
			})
			// Until the page names itself, a visit keeps the title and icon its URL had.
			contents.on("did-navigate", (_event, url) => {
				remember(open, url, "", false)
				// A new document: the last one's requests and its Allow Once go with it.
				prompts.forget(open.id)
				syncPrompt()
				// Its matches were the page it left; the find bar closes with them.
				if (finding?.tab === open.id) closeOverlay()
				// A new document starts with no media of its own: the old one's report goes, and the player with it.
				open.media = null
				open.heardAt = contents.isCurrentlyAudible() ? performance.now() : null
				publish()
			})
			// The page keeps the keyboard while its prompt shows, so Escape there dismisses the prompt.
			contents.on("before-input-event", (event, input) => {
				if (input.type !== "keyDown" || input.key !== "Escape") return
				if (overlay?._tag !== "PermissionPrompt" || shownTab() !== open) return
				const request = prompts.first(open.id)
				if (request === undefined) return
				event.preventDefault()
				answerPrompt(request.id, "Dismiss")
			})
			contents.on("found-in-page", (_event, result) => foundInPage(open.id, result))
			// Within the page, the document's title is already what it is; Electron gives the URL for none.
			contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
				const title = contents.getTitle()
				if (isMainFrame) remember(open, url, title === url ? "" : title, true)
				publish()
			})
			contents.on("audio-state-changed", ({ audible }) => {
				if (audible) open.heardAt = performance.now()
				publish()
			})
			contents.on(
				"did-frame-navigate",
				(_event, url, _code, _text, isMainFrame, processId, routingId) => {
					const frame = webFrameMain.fromId(processId, routingId)
					if (frame !== undefined && boostFor(owner.boosts, url) !== undefined)
						boostFrame(owner, frame)
					// A frame that asked and then went elsewhere no longer waits for an answer.
					if (!isMainFrame) dropLeftFrames(open.id)
				},
			)
			// A crashed page asks nothing any more; reloading it starts afresh.
			contents.on("render-process-gone", (_event, { reason }) => {
				prompts.forget(open.id)
				signIns.forget(open.id)
				syncPrompt()
				// Electron leaves a crashed page blank; the UI says so, with Reload, in its place.
				if (reason !== "clean-exit" && !contents.isDestroyed())
					setProblem(open, PageProblem.cases.Crashed.make({}))
			})
			contents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
				// ERR_ABORTED: the load was stopped, or became a download, and there is nothing to say.
				if (isMainFrame && code !== ERR_ABORTED)
					setProblem(open, PageProblem.cases.LoadFailed.make({ code, description }))
			})
			// A new document, Try Again's among them, starts with nothing wrong until it fails in turn.
			contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
				if (isMainFrame && !isSameDocument) setProblem(open, null)
			})
			// A page's "Leave site?" (`beforeunload`): Electron cancels the leaving unless it is let go.
			contents.on("will-prevent-unload", (event) => {
				if (askToLeave()) {
					event.preventDefault()
					return
				}
				// Stay: a close waiting on the page is called off.
				clearTimeout(unloading.get(open.id))
				unloading.delete(open.id)
			})
			// Electron cancels a request to sign in that nobody answers; held, it is asked when the tab shows.
			contents.on("login", (event, details, authInfo, callback) => {
				event.preventDefault()
				const host = authInfo.isProxy
					? `${authInfo.host}:${authInfo.port}`
					: URL.canParse(details.url)
						? new URL(details.url).host
						: authInfo.host
				signIns.add({ tab: open.id, host, realm: authInfo.realm, proxy: authInfo.isProxy }, callback)
				syncPrompt()
			})
			chooseBluetoothDevices(contents)
			contents.on("page-favicon-updated", (_event, favicons) => {
				open.favicon = favicons[0] ?? null
				describePage(owner, { url: contents.getURL(), title: "", favicon: open.favicon })
				publish()
			})
			contents.setWindowOpenHandler(({ url: target, disposition }) => {
				// A popup with window features (OAuth sign-in, a payment sheet) stays a real window, so
				// `window.opener` keeps working; links that open a tab become one.
				if (disposition === "new-window") return { action: "allow" }
				if (disposition === "foreground-tab" && peeks(open, contents, target)) {
					openPeek(owner, target, open.id)
					return { action: "deny" }
				}
				const opened = openTab(owner, target, disposition !== "background-tab", "Today")
				openers.set(opened.id, open.id)
				return { action: "deny" }
			})
			contents.on("did-create-window", (popup) => windowOpeners.set(popup.webContents.id, open.id))
			contents.on("context-menu", (_event, params) => contextMenu(contents, params))
			// A press in a pane focuses it, and so does the keyboard arriving there another way (Tab, an
			// extension's `focus()`), which only `focus` hears.
			// An agent's clicks in a tab it drives come this way too, and must not move the user's focus.
			contents.on("before-mouse-event", (_event, mouse) => {
				if (mouse.type === "mouseDown" && !isDriven(open.id)) focusPane(open.id)
			})
			contents.on("focus", () => focusPane(open.id))
			contents.on("enter-html-full-screen", () => enterPageFullScreen(open, view))
			contents.on("leave-html-full-screen", () => leavePageFullScreen(open.id))
			contents.on("destroyed", () => {
				if (open.contents === contents) close(open.id)
			})
		}

		/** A page of `owner`'s for Peek or a Little Arc, which may become a tab's (`attach`). */
		const loosePage = (owner: Profile) => {
			const view = new WebContentsView({
				webPreferences: { session: owner.session, sandbox: true, contextIsolation: true },
			})
			view.setBorderRadius(10)
			return view
		}

		/** Closes a page no tab has: Peek's, or a Little Arc's. */
		const closeLoosePage = (view: WebContentsView) => {
			if (!view.webContents.isDestroyed()) view.webContents.close()
		}

		/**
		 * Floats `url` in Peek over the tab `opener`, a Favorite or Pinned tab, whose link opened it. Escape, a
		 * press outside it or another overlay closes it; Open in Tab keeps it as a Today tab.
		 */
		const openPeek = (owner: Profile, url: string, opener: TabId) => {
			dropPeek()
			const view = loosePage(owner)
			const contents = view.webContents
			const current = () => peek?.view === view
			peek = { owner, view, opener }
			contents.on("did-start-loading", publish)
			contents.on("did-stop-loading", publish)
			contents.on("page-title-updated", publish)
			contents.on("did-navigate", publish)
			contents.on("did-navigate-in-page", publish)
			// A link in Peek that opens a tab opens a real one, and that tab takes Peek's place on screen.
			contents.setWindowOpenHandler(({ url: target, disposition }) => {
				if (disposition === "new-window") return { action: "allow" }
				const opened = openTab(owner, target, disposition !== "background-tab", "Today")
				openers.set(opened.id, opener)
				return { action: "deny" }
			})
			contents.on("did-create-window", (popup) => windowOpeners.set(popup.webContents.id, opener))
			contents.on("before-input-event", (event, input) => {
				if (!current() || input.type !== "keyDown" || input.key !== "Escape") return
				event.preventDefault()
				closeOverlay()
			})
			contents.on("context-menu", (_event, params) => {
				if (current()) contextMenu(contents, params, owner)
			})
			// The page closed itself (`window.close()`) or its renderer went: its view must not stay over the tab.
			contents.on("destroyed", () => {
				if (!current()) return
				peek = null
				if (!tearingDown()) window.contentView.removeChildView(view)
				if (overlay?._tag === "Peek") closeOverlay()
			})
			openOverlay(Overlay.cases.Peek.make({}), false)
			contents.focus()
			void contents.loadURL(url)
		}

		/** Takes Peek's page away and closes it. */
		const dropPeek = () => {
			if (peek === null) return
			const { view } = peek
			peek = null
			if (!tearingDown()) window.contentView.removeChildView(view)
			closeLoosePage(view)
		}

		/** Keeps the page in Peek as a Today tab, as it is, history and all, and goes to it. */
		const openPeekInTab = () => {
			if (peek === null || peek.view.webContents.isDestroyed()) return
			const { owner, view, opener } = peek
			// No longer Peek's: closing the overlay leaves it open.
			peek = null
			const contents = view.webContents
			const open = addTab(owner, "Today", { url: contents.getURL(), title: contents.getTitle() })
			openers.set(open.id, opener)
			attach(open, view)
			closeOverlay()
			select(open.id)
		}

		/** Loads the UI's build in `contents`, as the page `query` names, or the sidebar without one. */
		const loadUi = (contents: Electron.WebContents, query?: Record<string, string>) => {
			if (UI_URL === undefined) return contents.loadFile(UI_FILE, query === undefined ? {} : { query })
			return contents.loadURL(
				query === undefined ? UI_URL : `${UI_URL}?${new URLSearchParams(query).toString()}`,
			)
		}

		/** The Little Arc whose window has the keyboard, if one does. */
		const focusedLittleArc = () => {
			const focused = BaseWindow.getFocusedWindow()
			return [...littleArcs.values()].find((little) => little.window === focused)
		}

		/**
		 * Opens a link from another app in a Little Arc, as Arc does: a small window of its own, in the
		 * profile on screen, with a toolbar to go back, copy the link, or move the page into the main window.
		 */
		const openLittleArc = (url: string) => {
			if (tearingDown()) return
			lastLittleArcId += 1
			const id = LittleArcId.make(String(lastLittleArcId))
			const owner = profile
			const littleWindow = new BaseWindow({
				width: LITTLE_ARC_WIDTH,
				height: LITTLE_ARC_HEIGHT,
				minWidth: 420,
				minHeight: 320,
				center: true,
				// The green button zooms rather than going full screen: made big, it becomes a tab (below).
				fullscreenable: false,
				titleBarStyle: "hiddenInset",
				trafficLightPosition: { x: 14, y: 13 },
				vibrancy: "sidebar",
				visualEffectState: "followWindow",
				show: false,
			})
			// The toolbar is the whole window, under the page: its colour frames the page as the sidebar's does.
			const toolbar = new WebContentsView({
				webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true },
			})
			toolbar.setBackgroundColor("#00000000")
			const view = loosePage(owner)
			view.setBorderRadius(8)
			littleWindow.contentView.addChildView(toolbar)
			littleWindow.contentView.addChildView(view)
			const little: LittleArcWindow = {
				id,
				owner,
				window: littleWindow,
				toolbar,
				view,
				favicon: null,
				toast: null,
				toastWait: undefined,
			}
			littleArcs.set(id, little)
			const current = () => littleArcs.get(id) === little
			const place = () => {
				const { width, height } = littleWindow.getContentBounds()
				toolbar.setBounds({ x: 0, y: 0, width, height })
				// Moved into the main window, the page is laid out there: the window may still be zooming.
				if (current()) view.setBounds(littleArcPageBounds(width, height, LITTLE_ARC_TOOLBAR_HEIGHT))
			}
			place()
			littleWindow.on("resize", place)
			// As in Arc, a Little Arc made big (the green button, or a double-click on its title bar) is
			// wanted as a tab: its page moves into the main window. macOS says so from inside the resize, so
			// the window is closed once that has returned.
			littleWindow.on("maximize", () => {
				setImmediate(() => {
					if (current() && !tearingDown()) openLittleArcInWindow(id)
				})
			})
			littleWindow.on("closed", () => {
				little.toastWait?.interruptUnsafe()
				// Moved into the main window, the page lives on as a tab; only the toolbar goes.
				if (current()) {
					littleArcs.delete(id)
					closeLoosePage(view)
				}
				if (!toolbar.webContents.isDestroyed()) toolbar.webContents.close()
				publish()
			})

			const contents = view.webContents
			contents.on("did-start-loading", publish)
			contents.on("did-stop-loading", publish)
			contents.on("page-title-updated", publish)
			contents.on("did-navigate", publish)
			contents.on("did-navigate-in-page", publish)
			contents.on("page-favicon-updated", (_event, favicons) => {
				little.favicon = favicons[0] ?? null
				publish()
			})
			// A link that opens a tab opens it in the main window, as Arc's Little Arc does.
			contents.setWindowOpenHandler(({ url: target, disposition }) => {
				if (disposition === "new-window") return { action: "allow" }
				const activate = disposition !== "background-tab"
				openTab(owner, target, activate, "Today")
				if (activate) window.focus()
				return { action: "deny" }
			})
			contents.on("context-menu", (_event, params) => {
				if (current()) contextMenu(contents, params, owner)
			})
			contents.on("destroyed", () => {
				if (current() && !littleWindow.isDestroyed()) littleWindow.close()
			})

			void loadUi(toolbar.webContents, littleArcQuery(id))
			void contents.loadURL(url)
			// Like the main window, it stays out of sight for agents' `hidden` and `background` launches.
			if (WINDOW_MODE === "background") littleWindow.showInactive()
			else if (WINDOW_MODE !== "hidden") littleWindow.show()
			contents.focus()
			publish()
		}

		/** Moves a Little Arc's page into the main window as a Today tab, as it is, and closes the Little Arc. */
		const openLittleArcInWindow = (id: LittleArcId) => {
			const little = littleArcs.get(id)
			if (little === undefined || little.view.webContents.isDestroyed()) return
			littleArcs.delete(id)
			little.window.contentView.removeChildView(little.view)
			const contents = little.view.webContents
			const open = addTab(little.owner, "Today", {
				url: contents.getURL(),
				title: contents.getTitle(),
				favicon: little.favicon,
			})
			attach(open, little.view)
			little.window.close()
			select(open.id)
			window.show()
			window.focus()
		}

		/** Says what was done in a Little Arc, in its toolbar, for as long as the main window's toast shows. */
		const showLittleArcToast = (little: LittleArcWindow, kind: ToastKind) => {
			lastToastId += 1
			little.toast = { id: lastToastId, kind }
			publish()
			// A later toast keeps its own time.
			little.toastWait?.interruptUnsafe()
			little.toastWait = runFork(
				Effect.sleep(TOAST_MS).pipe(
					Effect.andThen(
						Effect.sync(() => {
							little.toastWait = undefined
							little.toast = null
							publish()
						}),
					),
				),
			)
		}

		/** Copies a Little Arc's address, and says so. */
		const copyLittleArcUrl = (little: LittleArcWindow, kind: "CopiedUrl" | "CopiedMarkdownUrl") => {
			const contents = little.view.webContents
			if (contents.isDestroyed()) return
			clipboard.writeText(
				kind === "CopiedUrl"
					? contents.getURL()
					: markdownLink(contents.getTitle(), contents.getURL()),
			)
			showLittleArcToast(little, kind)
		}

		const navigateLittleArc = (id: LittleArcId, navigation: LittleArcNavigation) => {
			const contents = littleArcs.get(id)?.view.webContents
			if (contents === undefined || contents.isDestroyed()) return
			Match.value(navigation).pipe(
				Match.when("Back", () => contents.navigationHistory.goBack()),
				Match.when("Forward", () => contents.navigationHistory.goForward()),
				Match.when("Reload", () => contents.reload()),
				Match.exhaustive,
			)
		}

		/** What a shortcut does to a page that is not a tab's; `closePage` is what closing it means there. */
		const runPageAction = (contents: Electron.WebContents, id: PageAction, closePage: () => void) => {
			if (contents.isDestroyed()) return
			const history = contents.navigationHistory
			Match.value(id).pipe(
				Match.when("CloseTab", closePage),
				Match.when("CopyUrl", () => clipboard.writeText(contents.getURL())),
				Match.when("CopyMarkdownUrl", () =>
					clipboard.writeText(markdownLink(contents.getTitle(), contents.getURL())),
				),
				Match.when("Reload", () => contents.reload()),
				Match.when("ReloadWithoutCache", () => contents.reloadIgnoringCache()),
				Match.when("GoBack", () => {
					if (history.canGoBack()) history.goBack()
				}),
				Match.when("GoForward", () => {
					if (history.canGoForward()) history.goForward()
				}),
				Match.when("ZoomIn", () => zoomSite("In", contents)),
				Match.when("ZoomOut", () => zoomSite("Out", contents)),
				Match.when("ActualSize", () => zoomSite("Reset", contents)),
				Match.when("Print", () => contents.print()),
				Match.when("OpenDevTools", () => contents.openDevTools()),
				Match.exhaustive,
			)
		}

		/**
		 * Asks the system to make Bark the default browser, for http and https links. macOS asks the user to
		 * confirm, so whether it is is asked again when the window has the focus back.
		 */
		const makeDefaultBrowser = () => {
			app.setAsDefaultProtocolClient("http")
			app.setAsDefaultProtocolClient("https")
			refreshDefaultBrowser()
		}

		const refreshDefaultBrowser = () => {
			const now = app.isDefaultProtocolClient("https")
			if (now === defaultBrowser) return
			defaultBrowser = now
			publish()
		}

		/** Closes the tab's page, if it has one, and forgets it; the tab itself is the caller's. */
		const closePage = (open: OpenTab) => {
			const { view, contents } = open
			if (view === null || contents === null) return
			open.view = null
			open.contents = null
			open.heardAt = null
			open.media = null
			tabOfContents.delete(contents.id)
			// Its page is gone, and with it what the page asked for and was allowed once.
			prompts.forget(open.id)
			open.problem = null
			signIns.forget(open.id)
			leavePageFullScreen(open.id)
			autoPictured.delete(open.id)
			window.contentView.removeChildView(view)
			// A destroyed page the extensions already dropped in their own `destroyed`, and they refuse one.
			if (!contents.isDestroyed()) {
				open.profile.extensions.removeTab(contents)
				contents.close()
			}
		}

		/** Puts the tab to sleep: its page closes, and it keeps its place, URL, title, icon and history. */
		const sleep = (open: OpenTab) => {
			const contents = live(open)
			if (contents === undefined) return
			open.url = urlOf(open)
			open.title = titleOf(open)
			open.history = historyOf(open)
			closePage(open)
			publish()
		}

		/**
		 * Puts to sleep the tabs left unseen for an hour, but not one a profile shows or one in use. A tab
		 * still waiting on a prompt sleeps too, which refuses the request nobody came to answer.
		 */
		const sleepIdleTabs = () => {
			if (tearingDown()) return
			const now = Date.now()
			const current = new Set(profiles.flatMap(shownIdsOf))
			for (const open of tabs.values()) {
				const contents = live(open)
				if (contents === undefined) continue
				const busy = contents.isCurrentlyAudible() || contents.isDevToolsOpened() || isDriven(open.id)
				if (sleepy({ current: current.has(open.id), busy, lastShown: open.lastShown }, now))
					sleep(open)
			}
		}

		/** What the Archive keeps of a tab: where it was, and the title and icon it showed. */
		const archivingOf = (open: OpenTab): ArchivingTab => ({
			url: urlOf(open),
			title: titleOf(open),
			favicon: open.favicon,
		})

		/** Puts the tabs in their profile's Archive and closes them. */
		const archive = (owner: Profile, ids: ReadonlyArray<TabId>, reason: ArchiveReason) => {
			const leaving = ids.flatMap((id) => {
				const open = tabs.get(id)
				return open === undefined ? [] : [archivingOf(open)]
			})
			// Tabs the browser archived on its own were not closed by the user, so ⇧⌘T leaves them be; cleared
			// ones it brings back, as it does any other closed tab.
			const reopenable = Match.value(reason).pipe(
				Match.when("Archived", () => false),
				Match.when("Cleared", () => !actingForAgent),
				Match.exhaustive,
			)
			for (const id of ids) close(id, reopenable)
			void runFork(archiveStore.add(owner.id, leaving, reason).pipe(Effect.andThen(publishState)))
		}

		/**
		 * Archives each profile's Today tabs left unseen longer than it keeps them, asleep or not, sparing
		 * those the sleep timer spares: one a profile shows, one playing sound, with developer tools open or
		 * driven by an agent.
		 */
		const archiveIdleTabs = () => {
			if (tearingDown()) return
			const now = Date.now()
			for (const owner of profiles) {
				const { after } = archiveStore.of(owner.id)
				const idle = owner.order.flatMap(({ id, zone }) => {
					const open = tabs.get(id)
					if (open === undefined) return []
					const contents = live(open)
					const busy =
						contents !== undefined &&
						(contents.isCurrentlyAudible() || contents.isDevToolsOpened() || isDriven(id))
					// Every pane of a split a profile shows is in sight, not only the focused one.
					const current = profiles.some((each) => shownIdsOf(each).includes(id))
					return archivable({ zone, current, busy, lastShown: open.lastShown }, after, now)
						? [id]
						: []
				})
				if (idle.length > 0) archive(owner, idle, "Archived")
			}
		}

		/** Opens the Archive over the page, or closes it when it is open. */
		const toggleArchive = () =>
			overlay?._tag === "Archive" ? closeOverlay() : openOverlay(Overlay.cases.Archive.make({}))

		const toggleShortcuts = () =>
			overlay?._tag === "Shortcuts" ? closeOverlay() : openOverlay(Overlay.cases.Shortcuts.make({}))

		/** Opens the archived tab again as a Today tab of the active profile, and takes it out of the Archive. */
		const restoreArchived = (id: ArchivedTabId) => {
			const owner = profile
			if (overlay?._tag === "Archive") closeOverlay()
			// Taken out of the Archive only when it can be opened: the window may be closing.
			if (tearingDown()) return
			void runFork(
				archiveStore.take(owner.id, id).pipe(
					Effect.map(
						Option.match({
							onNone: publish,
							onSome: ({ url, title, favicon }) => {
								if (tearingDown() || !profiles.includes(owner)) return
								select(addTab(owner, "Today", { url, title, favicon }).id)
							},
						}),
					),
				),
			)
		}

		const setArchiveAfter = (after: ArchiveAfter) =>
			void runFork(archiveStore.setAfter(profile.id, after).pipe(Effect.andThen(publishState)))

		/** Opens the sheet that imports from Arc and reads Arc into it, or shows the import that is running. */
		const openArcImport = () => {
			openOverlay(Overlay.cases.ArcImport.make({}))
			if (arcImporting) return
			const scan = ++arcScan
			arcImport = ArcImport.cases.Scanning.make({})
			publish()
			const installed = new Set(profile.session.extensions.getAllExtensions().map(({ id }) => id))
			runFork(
				arc.readLibrary(installed).pipe(
					Effect.map((found) => {
						if (scan !== arcScan || arcImporting || overlay?._tag !== "ArcImport") return
						arcImport = found
						publish()
					}),
				),
			)
		}

		/**
		 * Brings over what the user chose from Arc, in this order: the cookies, so the tabs open signed in;
		 * the extensions, from the Web Store; then Arc's Favorites as Favorites and the spaces' pinned tabs
		 * as Pinned, in the background, skipping what Bark already has. Each part that fails is a problem
		 * the sheet lists; the rest still comes over.
		 */
		const importFromArc = (selection: ArcSelection) => {
			if (arcImport?._tag !== "Ready" || arcImporting) return
			const library: ArcLibrary = arcImport.library
			// Everything goes to the profile on screen now, even if another is switched to meanwhile.
			const target = profile
			const withCookies = selection.cookies && library.cookies !== null
			const extensionsToInstall = library.extensions.filter(
				({ id }) =>
					selection.extensionIds.includes(id) &&
					target.session.extensions.getExtension(id) === null,
			)
			const total = (withCookies ? 1 : 0) + extensionsToInstall.length + 1
			let finished = 0
			const progress = (step: ArcImportStep) => {
				arcImport = ArcImport.cases.Importing.make({ step, finished, total })
				publish()
			}
			arcImporting = true
			const program = Effect.gen(function* () {
				const problems: Array<string> = []
				let cookies = 0
				if (withCookies) {
					progress("Cookies")
					cookies = yield* arc
						.importCookies((details) => target.session.cookies.set(details))
						.pipe(
							Effect.catchTag("ArcImportProblem", ({ message }) => {
								problems.push(message)
								return Effect.succeed(0)
							}),
						)
					finished += 1
				}
				let extensions = 0
				for (const { id, name } of extensionsToInstall) {
					progress("Extensions")
					const installed = yield* Effect.tryPromise(() =>
						installExtension(id, {
							session: target.session,
							extensionsPath: extensionsPathOf(target),
						}),
					).pipe(
						Effect.as(true),
						Effect.orElseSucceed(() => false),
					)
					if (installed) extensions += 1
					else problems.push(`${name} couldn't be installed from the Chrome Web Store.`)
					finished += 1
				}
				progress("Tabs")
				const plan = importPlan(
					library,
					selection,
					new Set([...tabs.values()].filter((open) => open.profile === target).map(urlOf)),
				)
				// The window closing, or the profile deleted, while the cookies and extensions came over
				// leaves nowhere to add the tabs.
				if (!tearingDown() && profiles.includes(target)) {
					for (const item of plan.favorites) addSleepingTab(target, "Favorite", item)
					// Arc's folders come over as folders, each made when its first tab comes.
					const made = new Map<string, FolderId>()
					for (const item of plan.pinned) {
						const tab = addSleepingTab(target, "Pinned", item)
						target.pinnedTree = placeInPath(target.pinnedTree, tab, item.folders, made, () =>
							FolderId.make(randomUUID()),
						)
					}
					settlePinned(target)
				}
				arcImport = ArcImport.cases.Done.make({
					favorites: plan.favorites.length,
					pinned: plan.pinned.length,
					skipped: plan.skipped,
					cookies,
					extensions,
					problems,
				})
			}).pipe(
				Effect.ensuring(
					Effect.sync(() => {
						arcImporting = false
						// The sheet was closed while the import ran: there is nothing left to show.
						if (overlay?._tag !== "ArcImport" && !overlayExiting) arcImport = null
						publish()
					}),
				),
			)
			runFork(program)
		}

		const run = (command: ShellCommand) =>
			ShellCommand.match(command, {
				OpenTab: ({ input }) => {
					openTab(profile, resolveInput(input), true, "Today")
				},
				SelectTab: ({ id }) => select(id),
				CloseTab: ({ id }) => closeAsking(id),
				ReloadTab: ({ id }) => {
					const open = tabs.get(id)
					const contents = open === undefined ? undefined : live(open)
					contents?.reload()
				},
				NavigateTab: ({ id, input }) => {
					const open = tabs.get(id)
					if (open === undefined) return
					const url = resolveInput(input)
					if (open.view === null) {
						// A sleeping tab wakes on the new page rather than where it was.
						open.url = url
						open.history = null
						wake(open).webContents.focus()
					} else {
						void open.view.webContents.loadURL(url)
						open.view.webContents.focus()
					}
				},
				MoveTab: ({ id, zone, index }) => move(id, zone, index),
				RunAction: ({ id }) => runUserAction(id),
				MovePinnedTab: ({ id, folder, index }) => movePinnedTab(id, folder, index),
				MoveFolder: ({ id, parent, index }) => moveFolder(id, parent, index),
				CreateFolder: ({ at, add }) => createFolderAt(at, add),
				ToggleFolderCollapsed: ({ id }) => toggleFolderCollapsed(id),
				RenameFolder: ({ id, name }) => renameFolder(id, name),
				ShowFolderMenu: ({ id }) => folderMenu(id),
				EditFolderName: ({ id }) => {
					if (folderOwner(id) !== undefined) renameFolderLater(id)
				},
				OpenPalette: ({ mode }) => openPalette(mode),
				OpenSiteControls: ({ anchor }) => openSiteControls(anchor),
				FindInPage: ({ text, forward }) => findInPage(text, forward),
				CloseOverlay: closeOverlay,
				FinishedOverlayExit: finishOverlayExit,
				StartedIntro: startedIntro,
				ShareSite: ({ x, y }) => shareSite(x, y),
				CaptureSite: () => void runFork(captureSite),
				SetSitePermission: ({ permission, setting }) => setSitePermission(permission, setting),
				AnswerPermissionPrompt: ({ id, answer }) => answerPrompt(id, answer),
				AnswerSignIn: ({ id, credentials }) => {
					signIns.answer(id, credentials)
					syncPrompt()
				},
				ToggleSiteMuted: toggleSiteMuted,
				ToggleTabMuted: ({ id }) => toggleTabMuted(id),
				ControlMedia: ({ id, action }) => controlMedia(id, action),
				DismissMedia: ({ id }) => dismissMedia(id),
				ZoomSite: ({ direction }) => zoomSite(direction),
				CreateBoost: createBoost,
				ChangeBoost: ({ id, change }) => changeBoost(id, change, profile),
				DeleteBoost: ({ id }) => deleteBoost(id, profile),
				ZapElements: () => void runFork(zapElements),
				ToggleExtensionPinned: ({ id }) => toggleExtensionPinned(id),
				BeginSidebarResize: beginResize,
				ResizeSidebar: ({ width }) => resize(width),
				EndSidebarResize: endResize,
				SelectProfile: ({ id }) => {
					const next = profileOf(id)
					if (next !== undefined) selectProfile(next)
				},
				ShowProfileMenu: ({ id, x, y }) => profileMenu(id, x, y),
				SetProfileIcon: ({ id, icon }) => setProfileIcon(id, icon),
				RenameProfile: ({ id, name }) => renameProfile(id, name),
				EditProfile: ({ id, x, y }) => editProfile(id, x, y),
				ShowNewMenu: ({ anchor }) => toggleNewMenu(anchor),
				ShowTabMenu: ({ id }) => tabMenu(id),
				ShowSiteMenu: ({ x, y }) => siteMenu(x, y),
				SelectTheme: ({ id }) => changeThemes(selectTheme(themes, id)),
				EditTheme: ({ backdrop }) => changeThemes(editActiveTheme(themes, backdrop, newThemeId())),
				PlayHaptic: ({ pattern }) => haptics.play(pattern),
				SetThemeMode: ({ mode }) =>
					changeThemes(setActiveThemeMode(themes, appearance(), mode, newThemeId())),
				DeleteTheme: ({ id }) => {
					// The other profiles in the deleted theme go back to the default one, as the active one does.
					for (const each of profiles) if (each.themeId === id) each.themeId = DEFAULT_THEME_ID
					saveProfiles()
					changeThemes(deleteTheme(themes, id))
				},
				OpenArcImport: openArcImport,
				ImportFromArc: ({ selection }) => importFromArc(selection),
				OpenDownloads: ({ anchor, expanded }) => openDownloads(anchor, expanded),
				OpenDownload: ({ id }) => {
					closeOverlay()
					downloads.open(id)
				},
				RevealDownload: ({ id }) => downloads.reveal(id),
				CancelDownload: ({ id }) => downloads.cancel(id),
				DragDownload: ({ id }) => downloads.startDrag(id, overlayView.webContents),
				ShowDownloadMenu: ({ id }) => downloads.menu(id),
				OpenDownloadsFolder: () => {
					closeOverlay()
					downloads.openFolder()
				},
				StopAgents: stopAgents,
				ToggleGroupCollapsed: ({ id }) => toggleGroupCollapsed(id),
				CloseGroup: ({ id }) => closeGroup(id),
				ToggleLiveFolderCollapsed: ({ id }) =>
					changeLiveFolder(id, (folder) => ({ ...folder, collapsed: !folder.collapsed })),
				OpenLiveFolderItem: ({ id, url }) => openLiveFolderItem(id, url),
				ConnectLiveFolder: () => void runFork(connectLiveFolders),
				ShowLiveFolderMenu: ({ id }) => liveFolderMenu(id),
				RestoreArchivedTab: ({ id }) => restoreArchived(id),
				ForgetArchivedTab: ({ id }) =>
					void runFork(archiveStore.forget(profile.id, id).pipe(Effect.andThen(publishState))),
				SetArchiveAfter: ({ after }) => setArchiveAfter(after),
				OpenPeekInTab: openPeekInTab,
				NavigateLittleArc: ({ id, navigation }) => navigateLittleArc(id, navigation),
				CopyLittleArcUrl: ({ id }) => {
					const little = littleArcs.get(id)
					if (little !== undefined) copyLittleArcUrl(little, "CopiedUrl")
				},
				OpenLittleArcInWindow: ({ id }) => openLittleArcInWindow(id),
				BeganTabDrag: ({ id }) => beginTabDrag(id),
				EndedTabDrag: endTabDrag,
				SplitWithTab: ({ id, side }) => splitWithTab(id, side),
				SplitWithNewTab: ({ input }) => splitWithNewTab(input),
				ResizeSplit: ({ id, sizes }) => resizeSplit(id, sizes),
				// As the system's buttons do in full screen: minimize cannot, so the sidebar draws it disabled.
				PressWindowButton: ({ button }) =>
					Match.value(button).pipe(
						Match.when("Close", () => window.close()),
						Match.when("Minimize", () => undefined),
						Match.when("Zoom", () => window.setFullScreen(false)),
						Match.exhaustive,
					),
			})

		/** The profile a live folder is in, and the folder. */
		const liveFolderOf = (id: LiveFolderId) => {
			for (const owner of profiles) {
				const folder = owner.liveFolders.find((each) => each.id === id)
				if (folder !== undefined) return { owner, folder }
			}
			return undefined
		}

		const saveLiveFolders = (owner: Profile) =>
			write(liveFoldersFile(owner), savedLiveFolders.write(owner.liveFolders))

		/** Changes the folder; a change to what is saved of it (its name, whether it is collapsed) is saved. */
		const changeLiveFolder = (
			id: LiveFolderId,
			change: (folder: Omit<LiveFolder, "profile">) => Omit<LiveFolder, "profile">,
		) => {
			const found = liveFolderOf(id)
			if (found === undefined) return
			found.owner.liveFolders = found.owner.liveFolders.map((each) =>
				each.id === id ? change(each) : each,
			)
			saveLiveFolders(found.owner)
			publish()
		}

		/** One read at a time: one asked for while another runs is dropped, as that one brings the news. */
		const liveFolderReads = yield* Semaphore.make(1)
		/** When the folders were last read, so coming back to the window reads them only when stale. */
		let liveFoldersReadAt = 0

		const settleLiveFolders = (
			change: (folder: Omit<LiveFolder, "profile">) => Omit<LiveFolder, "profile">,
		) => {
			liveFoldersReadAt = performance.now()
			for (const owner of profiles) {
				owner.liveFolders = owner.liveFolders.map((each) =>
					each.source === "GitHubPullRequests" ? change(each) : each,
				)
			}
			publish()
		}

		/** Reads every Pull Requests folder's items again: one read serves every profile's. Never fails. */
		const fetchLiveFolders = Effect.suspend(() =>
			profiles.some((each) => each.liveFolders.length > 0)
				? github.pullRequests.pipe(
						Effect.match({
							onSuccess: (items) =>
								settleLiveFolders((folder) => ({
									...folder,
									status: "Ready",
									error: null,
									items,
								})),
							onFailure: (error) =>
								Match.valueTags(error, {
									GitHubSignedOut: () =>
										settleLiveFolders((folder) => ({
											...folder,
											status: "SignedOut",
											error: null,
											items: [],
										})),
									// The last items stay: a dropped connection is no reason to empty the folder.
									GitHubUnavailable: ({ message }) =>
										settleLiveFolders((folder) => ({
											...folder,
											status: "Failed",
											error: message,
										})),
								}),
						}),
					)
				: Effect.void,
		).pipe(
			Semaphore.withPermitsIfAvailable(liveFolderReads, 1),
			Effect.asVoid,
			Effect.withSpan("Browser.fetchLiveFolders"),
		)

		/** Reads the folders now, from a menu, a click or the window coming back. */
		const refreshLiveFolders = () => {
			runFork(fetchLiveFolders)
		}

		const addLiveFolder = (owner: Profile, source: LiveFolderSource) => {
			owner.liveFolders = [
				...owner.liveFolders,
				{
					id: LiveFolderId.make(randomUUID()),
					source,
					name: liveFolderName(source),
					collapsed: false,
					status: "Loading",
					error: null,
					items: [],
				},
			]
			saveLiveFolders(owner)
			publish()
			refreshLiveFolders()
		}

		const removeLiveFolder = (id: LiveFolderId) => {
			const found = liveFolderOf(id)
			if (found === undefined) return
			found.owner.liveFolders = found.owner.liveFolders.filter((each) => each.id !== id)
			saveLiveFolders(found.owner)
			publish()
		}

		/** Selects the folder's profile's tab already on the item, or opens one on it. */
		const openLiveFolderItem = (id: LiveFolderId, url: string) => {
			const found = liveFolderOf(id)
			if (found === undefined) return
			const existing = found.owner.order.find(({ id: tab }) => {
				const open = tabs.get(tab)
				return open !== undefined && isItemTab(url, urlOf(open))
			})
			if (existing !== undefined) select(existing.id)
			else openTab(found.owner, url, true, "Today")
		}

		/**
		 * The folder's key: looks for a GitHub sign-in again and reads the folders with it. With none, says
		 * how to sign in with the GitHub CLI.
		 */
		const connectLiveFolders = Effect.gen(function* () {
			if (yield* github.lookAgain) return yield* fetchLiveFolders
			const { response } = yield* Effect.promise(() =>
				dialog.showMessageBox(window, {
					type: "info",
					message: "Sign in to GitHub",
					detail: "Bark reads your pull requests with the GitHub CLI's sign-in. Run “gh auth login” in Terminal (or set GITHUB_TOKEN), then click the key again.",
					buttons: ["OK", "How to Sign In"],
					defaultId: 0,
					cancelId: 0,
				}),
			)
			if (response === 1 && !tearingDown()) openTab(profile, GH_LOGIN_HELP, true, "Today")
		}).pipe(Effect.withSpan("Browser.connectLiveFolders"))

		const liveFolderMenu = (id: LiveFolderId) => {
			const found = liveFolderOf(id)
			if (found === undefined) return
			Menu.buildFromTemplate([
				{ label: found.folder.name, enabled: false },
				{ type: "separator" },
				{ label: "Refresh", click: refreshLiveFolders },
				{
					label: "Open Pull Requests on GitHub",
					click: () => openTab(found.owner, "https://github.com/pulls", true, "Today"),
				},
				{ type: "separator" },
				{ label: "Remove Folder", click: () => removeLiveFolder(id) },
			]).popup({ window })
		}

		/** Every profile's downloads go to the one Downloads folder and the one bucket. */
		const downloads = yield* makeDownloads({
			uiSession: session.defaultSession,
			window,
			onChange: publish,
			// Opening or showing a file takes the user to another app; the bucket has done its job.
			beforeMenuAction: closeOverlay,
			admit: (contents) =>
				admitDownload === null ||
				// BOUNDARY: Electron types it as always there, but a download the session starts has none.
				(contents as Electron.WebContents | null) === null ||
				!drivenOrOpenedByDriven(contents)
					? Effect.succeed(true)
					: admitDownload(contents),
		})

		/**
		 * Starts a profile: its session with the Chrome user agent, its extensions host and the Chrome Web
		 * Store, its site permissions, and what it `saved`. Its tabs are opened by the caller, and `ready`
		 * installs the Web Store and loads its extensions.
		 */
		const makeProfile = ({ id, name, themeId, icon }: ProfileMeta, saved: SavedProfile) => {
			const dir = profileDir(userData, id)
			const partition = profilePartition(id)
			const profileSession = session.fromPartition(partition)
			profileSession.setUserAgent(chromeUserAgent(profileSession.getUserAgent()))
			profileSession.registerPreloadScript({ type: "frame", filePath: MEDIA_PRELOAD })
			profileSession.registerPreloadScript({ type: "frame", filePath: EXTENSION_PRELOAD })
			profileSession.registerPreloadScript({ type: "service-worker", filePath: EXTENSION_PRELOAD })
			const owner: Profile = {
				id,
				name,
				themeId,
				icon,
				dir,
				partition,
				session: profileSession,
				extensions: new ElectronChromeExtensions({
					session: profileSession,
					createTab: (details) => {
						const open = openTab(
							owner,
							details.url ?? "about:blank",
							details.active !== false,
							"Today",
						)
						return Promise.resolve([(open.view ?? wake(open)).webContents, window])
					},
					// The library also calls this back when told which of a background profile's tabs is active;
					// an extension selects a tab only in the profile on screen, so that never switches profiles.
					selectTab: (contents) => {
						const tabId = tabIdOf(contents)
						if (tabId !== undefined && tabId !== owner.adding && owner === profile) select(tabId)
					},
					removeTab: (contents) => {
						const tabId = tabIdOf(contents)
						if (tabId !== undefined) close(tabId)
					},
					// One window for now: an extension's new window opens as a tab in it.
					createWindow: (details) => {
						const urls = details.url === undefined ? [] : [details.url].flat()
						for (const url of urls) openTab(owner, url, true, "Today")
						return Promise.resolve(window)
					},
				}),
				order: [],
				pinnedTree: [],
				activeTabId: null,
				liveFolders: saved.liveFolders,
				closed: [],
				history: saved.history,
				historyChanged: false,
				splits: [],
				pinned: Option.getOrElse(saved.pinned, (): ReadonlySet<string> => new Set()),
				decisions: saved.decisions,
				boosts: saved.boosts,
				savedSnapshot: "",
				closedSnapshot: "",
				adding: null,
			}
			downloads.track(profileSession)
			profileSession.extensions.on("extension-loaded", publish)
			profileSession.extensions.on("extension-unloaded", publish)

			/**
			 * The site controls decide these four per site, and a request for one still at Ask waits for the
			 * prompt (`requestPermission`). What they do not cover is granted, as Electron does with no handler.
			 */
			profileSession.setPermissionRequestHandler((contents, permission, callback, details) => {
				const mediaTypes = "mediaTypes" in details ? (details.mediaTypes ?? []) : []
				requestPermission(
					owner,
					contents,
					details,
					permissionsAsked(permission, mediaTypes),
					callback,
				)
			})
			/**
			 * A check only reads a permission, and Electron can answer it only yes or no, not "would ask": so
			 * a permission still at Ask reads as not granted until the site requests it and is allowed.
			 */
			profileSession.setPermissionCheckHandler(
				(contents, permission, requestingOrigin, { mediaType }) => {
					const origin = originOf(requestingOrigin)
					const tab = contents === null ? undefined : tabIdOf(contents)
					const asked = permissionsAsked(permission, mediaType === undefined ? [] : [mediaType])
					return verdictFor(owner.decisions, origin, asked, grantedOnceIn(tab, origin)) === "Allow"
				},
			)
			/**
			 * Screen sharing (`getDisplayMedia`). Electron refuses it without a handler, so a site like Meet
			 * says the screen cannot be shared. On macOS 15 and later the system's own picker chooses what is
			 * shared and this handler is not called; elsewhere it offers the screens and windows in a menu.
			 */
			profileSession.setDisplayMediaRequestHandler(
				(request, callback) => {
					pickDisplayMedia(request.audioRequested).then(callback, () => callback(null))
				},
				{ useSystemPicker: true },
			)
			/**
			 * WebHID, WebUSB and Web Serial ask which device to connect to; Electron refuses the request when
			 * nobody answers. The devices are offered in a menu, and dismissing it connects none.
			 */
			profileSession.on("select-hid-device", (event, { deviceList, frame }, callback) => {
				event.preventDefault()
				choose([
					{
						title: `${askerOf(frame?.url)} wants to connect to a device`,
						choices: deviceList.map(({ deviceId, name }) => ({ id: deviceId, label: name })),
					},
				]).then(callback, () => callback(null))
			})
			profileSession.on("select-usb-device", (event, { deviceList, frame }, callback) => {
				event.preventDefault()
				choose([
					{
						title: `${askerOf(frame?.url)} wants to connect to a USB device`,
						choices: deviceList.map((device) => ({
							id: device.deviceId,
							label: [device.manufacturerName, device.productName]
								.filter((part) => part !== undefined && part !== "")
								.join(" "),
						})),
					},
				]).then(
					(id) => callback(id ?? undefined),
					() => callback(),
				)
			})
			/**
			 * Pairing a Bluetooth device on Windows and Linux (macOS pairs on its own): Electron fails it
			 * without a handler. A device that wants a PIN typed in is not paired; Bark has nowhere to type it.
			 */
			profileSession.setBluetoothPairingHandler(({ pairingKind, pin }, callback) => {
				if (pairingKind === "providePin") return callback({ confirmed: false })
				dialog
					.showMessageBox(window, {
						type: "question",
						message: "Pair with this Bluetooth device?",
						detail: pairingKind === "confirmPin" ? `Check that it shows the PIN ${pin}.` : "",
						buttons: ["Pair", "Cancel"],
						defaultId: 0,
						cancelId: 1,
					})
					.then(
						({ response }) => callback({ confirmed: response === 0 }),
						() => callback({ confirmed: false }),
					)
			})
			profileSession.on("select-serial-port", (event, portList, contents, callback) => {
				event.preventDefault()
				choose([
					{
						title: `${askerOf(contents.getURL())} wants to connect to a serial port`,
						choices: portList.map(({ portId, portName, displayName }) => ({
							id: portId,
							label: displayName ?? portName,
						})),
					},
				]).then(
					(id) => callback(id ?? ""),
					() => callback(""),
				)
			})

			const extensionsPath = extensionsPathOf({ id, dir })
			const ready = Effect.gen(function* () {
				yield* Effect.promise(() =>
					installChromeWebStore({ session: profileSession, extensionsPath }),
				)
				for (const extensionId of PREINSTALL) {
					if (profileSession.extensions.getExtension(extensionId) !== null) continue
					yield* Effect.tryPromise(() =>
						installExtension(extensionId, { session: profileSession, extensionsPath }),
					).pipe(
						Effect.catch((error) =>
							Effect.logWarning(`Could not install extension ${extensionId}`, error),
						),
					)
				}
				// A profile from before extensions could be pinned keeps them all in the address bar.
				if (Option.isNone(saved.pinned)) {
					owner.pinned = new Set(
						profileSession.extensions.getAllExtensions().map((each) => each.id),
					)
					yield* storage.write(
						pinnedExtensionsFile(owner),
						savedPinnedExtensions.write(owner.pinned),
					)
				}
			})
			profiles.push(owner)
			return { owner, ready }
		}

		/** Makes the profile's directory, reads what it saved there, and starts it. */
		const startProfile = Effect.fn("Browser.startProfile")(function* (meta: ProfileMeta) {
			const dir = profileDir(userData, meta.id)
			yield* storage.makeDirectory(dir)
			yield* archiveStore.open(meta.id, dir)
			return makeProfile(meta, {
				liveFolders: savedLiveFolders.read(yield* storage.read(join(dir, savedLiveFolders.name))),
				pinned: savedPinnedExtensions.read(
					yield* storage.read(join(dir, savedPinnedExtensions.name)),
				),
				decisions: decodeDecisions(yield* storage.read(join(dir, "site-permissions.json"))),
				history: savedHistory.read(yield* storage.read(join(dir, savedHistory.name))),
				boosts: savedBoosts.read(yield* storage.read(join(dir, savedBoosts.name))),
			})
		})
		/** One profile is made at a time, so the next one's name, theme and icon follow from it. */
		const profileStarts = yield* Semaphore.make(1)

		/** A new profile, after the others, in the next theme: on screen at once, with the palette open. */
		const newProfile = () =>
			void runFork(
				Effect.suspend(() =>
					startProfile({
						id: ProfileId.make(randomUUID().slice(0, 8)),
						name: nextProfileName(profiles.map((each) => each.name)),
						themeId: nextProfileTheme(profiles.map((each) => each.themeId)),
						icon: nextProfileIcon(profiles.map((each) => each.icon)),
					}),
				).pipe(
					Effect.map(({ owner, ready }) => {
						runFork(ready)
						// The window may have started to close while the profile's files were read.
						if (tearingDown()) return
						selectProfile(owner)
						openPalette("NewTab")
					}),
					profileStarts.withPermit,
				),
			)

		/**
		 * Deletes the profile after asking: its tabs close, and its cookies, history and extensions are
		 * gone from disk. The default profile, whose files are the browser's own, stays.
		 */
		const deleteProfile = Effect.fn("Browser.deleteProfile")(function* (target: Profile) {
			if (target.id === DEFAULT_PROFILE_ID || profiles.length === 1) return
			const { response } = yield* Effect.promise(() =>
				dialog.showMessageBox(window, {
					type: "warning",
					message: `Delete “${target.name}”?`,
					detail: "Its tabs close, and its cookies, history and extensions are deleted. This cannot be undone.",
					buttons: ["Delete Profile", "Cancel"],
					defaultId: 1,
					cancelId: 1,
				}),
			)
			if (response !== 0 || !profiles.includes(target) || tearingDown()) return
			if (overlay?._tag === "EditProfile" && overlay.id === target.id) closeOverlay()
			if (target === profile) {
				const at = profiles.indexOf(target)
				const neighbour = profiles[at - 1] ?? profiles[at + 1]
				if (neighbour !== undefined) selectProfile(neighbour)
			}
			for (const { id } of target.order) close(id)
			// Its Little Arcs and its Peek go too: moved into the window later, they would bring it back.
			if (peek?.owner === target && overlay?._tag === "Peek") closeOverlay()
			for (const little of [...littleArcs.values()]) if (little.owner === target) little.window.close()
			profiles.splice(profiles.indexOf(target), 1)
			archiveStore.close(target.id)
			saveProfiles()
			publish()
			yield* Effect.promise(() => target.session.clearStorageData())
			yield* storage.removeDirectory(target.dir)
		})

		/** Opens the profile's name and icon editor over its icon at `x`, `y` in the bottom bar. */
		const editProfile = (id: ProfileId, x: number, y: number) =>
			openOverlay(Overlay.cases.EditProfile.make({ id, anchor: { x, y, width: 0, height: 0 } }))

		/** The longest name a profile can have: past it the bottom bar's tooltips and menus get unwieldy. */
		const MAX_NAME = 40

		const renameProfile = (id: ProfileId, name: string) => {
			const target = profileOf(id)
			const trimmed = name.trim().slice(0, MAX_NAME)
			if (target === undefined || trimmed === "" || trimmed === target.name) return
			target.name = trimmed
			saveProfiles()
			publish()
		}

		const setProfileIcon = (id: ProfileId, icon: ProfileIcon) => {
			const target = profileOf(id)
			if (target === undefined) return
			target.icon = icon
			saveProfiles()
			publish()
		}

		/** A profile's own menu, from a right click on its icon: its icon and theme, and deleting it. */
		const profileMenu = (id: ProfileId, x: number, y: number) => {
			const target = profileOf(id)
			if (target === undefined) return
			Menu.buildFromTemplate([
				{ label: target.name, enabled: false },
				{ type: "separator" },
				{ label: "Edit Name and Icon…", click: () => editProfile(id, x, y) },
				{ type: "separator" },
				{
					label: "Edit Theme…",
					click: () => {
						selectProfile(target)
						if (overlay?._tag !== "ThemeEditor") runFootAction("EditTheme")
					},
				},
				{ type: "separator" },
				{
					label: "Delete Profile…",
					enabled: target.id !== DEFAULT_PROFILE_ID && profiles.length > 1,
					click: () => void runFork(deleteProfile(target)),
				},
			]).popup({ window })
		}

		/** The bottom bar's plus menu, drawn in the overlay's view above the plus; the plus again closes it. */
		const toggleNewMenu = (anchor: Rect) =>
			overlay?._tag === "NewMenu" ? closeOverlay() : openOverlay(Overlay.cases.NewMenu.make({ anchor }))

		// The UI shows the extensions' buttons; their icons load over `crx://` in the UI's own session.
		ElectronChromeExtensions.handleCRXProtocol(session.defaultSession)
		// An adaptive theme follows the system's light and dark mode.
		nativeTheme.on("updated", publish)
		// The update's progress shows at the sidebar's foot.
		const stopUpdates = updater.onChange(publish)
		yield* Effect.addFinalizer(() => Effect.sync(stopUpdates))

		const started = yield* Effect.forEach(savedProfiles.profiles, startProfile)
		const first = profileOf(savedProfiles.active) ?? started[0]?.owner
		if (first === undefined) return yield* Effect.die("readProfiles always gives at least one profile")
		profile = first
		themes = normalize({ ...themes, themeId: first.themeId })
		for (const { ready } of started) yield* ready

		const fromUi = (sender: Electron.WebContents) =>
			sender === ui.webContents ||
			sender === overlayView.webContents ||
			[...littleArcs.values()].some((little) => little.toolbar.webContents === sender)
		ipcMain.on(Channel.ready, (event) => {
			if (!fromUi(event.sender)) return
			// A view that loaded again has nothing yet.
			if (event.sender === overlayView.webContents) sentHistory = null
			publish()
		})
		ipcMain.on(Channel.command, (event, raw: unknown) => {
			if (!fromUi(event.sender)) return
			const command = decodeCommand(raw)
			if (command._tag === "None") return
			// Whatever the palette asks for is its last word: it closes, and the page has the keyboard again.
			// The site controls stay open while their rows are toggled, and say when to close.
			// The site controls saying they are gone, while the palette opened over them, is not the palette's.
			// So is what the plus menu asks for: a row was chosen, and what it opens takes the menu's place.
			const fromPalette =
				event.sender === overlayView.webContents &&
				(overlay?._tag === "Palette" || overlay?._tag === "NewMenu")
			if (fromPalette && command.value._tag !== "FinishedOverlayExit") closeOverlay()
			run(command.value)
		})
		// BOUNDARY: a page's own report of its media, from its main frame's preload, decoded before use.
		ipcMain.on(Channel.media, (event, raw: unknown) => {
			const id = tabIdOf(event.sender)
			const open = id === undefined ? undefined : tabs.get(id)
			if (open === undefined || event.senderFrame !== event.sender.mainFrame) return
			const report = decodeMediaReport(raw)
			if (report._tag === "None") return
			open.media = report.value
			publish()
		})

		if (process.platform === "darwin") window.setWindowButtonVisibility(sidebarVisible)
		window.on("resize", layout)
		// Out of the window's full screen (the green button, ⌃⌘F), a page is out of its own full screen too.
		// The sidebar draws the window's buttons only in full screen.
		window.on("enter-full-screen", publish)
		window.on("leave-full-screen", () => {
			publish()
			const page = fullScreenTab === null ? undefined : tabs.get(fullScreenTab)
			const contents = page === undefined ? undefined : live(page)
			fullScreenForPage = false
			if (contents !== undefined) void runFork(exitPageFullScreen(contents))
			if (page !== undefined) leavePageFullScreen(page.id)
		})
		window.on("close", () => {
			// Saved while the pages still answer, before closing makes them unreadable.
			save(writeFileSync)
			saveHistory(writeFileSync)
			windowClosing = true
			stopAnimation()
			overlayDeadline.cancel()
		})
		window.on("closed", () => app.quit())
		/**
		 * A page's own certificate that Chromium does not trust (expired, self-signed, for another name).
		 * Electron refuses it silently, leaving the tab blank; Chrome warns and lets the person go on. Here
		 * the person is asked, and a certificate trusted anyway stays trusted for its host until Bark quits.
		 * A frame's or a script's bad certificate is still refused without asking, as Chrome does.
		 */
		const trustedAnyway = new Set<string>()
		const askingTrust = new Map<string, Array<(trusted: boolean) => void>>()
		app.on("certificate-error", (event, _contents, url, error, certificate, callback, isMainFrame) => {
			const host = URL.canParse(url) ? new URL(url).host : url
			const key = JSON.stringify([host, certificate.fingerprint])
			if (trustedAnyway.has(key)) {
				event.preventDefault()
				callback(true)
				return
			}
			if (!isMainFrame) return
			event.preventDefault()
			const waiting = askingTrust.get(key)
			if (waiting !== undefined) {
				waiting.push(callback)
				return
			}
			askingTrust.set(key, [callback])
			const settle = (trusted: boolean) => {
				if (trusted) trustedAnyway.add(key)
				for (const respond of askingTrust.get(key) ?? []) respond(trusted)
				askingTrust.delete(key)
			}
			dialog
				.showMessageBox(window, {
					type: "warning",
					message: `Your connection to ${host} is not private`,
					detail: `Its certificate is not trusted (${error}). Someone could be trying to read what you send it, such as passwords or card numbers.`,
					buttons: ["Go Back", "Visit Anyway"],
					defaultId: 0,
					cancelId: 0,
				})
				.then(
					({ response }) => settle(response === 1),
					() => settle(false),
				)
		})
		/**
		 * A site asks for a certificate to identify the person. Electron would send the first one it finds
		 * without asking; here the person picks one, or sends none.
		 */
		app.on("select-client-certificate", (event, _contents, url, certificates, callback) => {
			event.preventDefault()
			const host = URL.canParse(url) ? new URL(url).host : url
			dialog
				.showMessageBox(window, {
					type: "question",
					message: `${host} asks for a certificate to identify you`,
					detail: "Choose the certificate to send, or send none.",
					buttons: [
						...certificates.map(
							({ subjectName, issuerName }) => `${subjectName} (${issuerName})`,
						),
						"Send None",
					],
					defaultId: 0,
					cancelId: certificates.length,
				})
				.then(
					({ response }) => callback(certificates[response]),
					() => callback(),
				)
		})
		// Leaving Bark floats the video on screen, as leaving its tab does. On macOS that is the app no
		// longer being the active one, so a Little Arc, a detached DevTools or the floating player itself
		// taking the focus does not count; elsewhere, the focus going to no window of Bark's.
		if (process.platform === "darwin") app.on("did-resign-active", floatShownVideos)
		else
			window.on("blur", () =>
				setImmediate(() => {
					if (BaseWindow.getFocusedWindow() === null) floatShownVideos()
				}),
			)
		window.on("minimize", floatShownVideos)
		window.on("hide", floatShownVideos)
		window.on("focus", landShownVideos)
		layout()
		stackOverlay()
		void loadUi(ui.webContents)
		void loadUi(overlayView.webContents, OVERLAY_QUERY)
		// The intro's cover hides the browser from the window's first frame, so the window waits for it.
		ui.webContents.once("did-finish-load", () =>
			overlay?._tag === "Intro"
				? introDeadline.restart(INTRO_START_DEADLINE_MS, Effect.sync(showWindow))
				: showWindow(),
		)

		for (const each of profiles) {
			const saved = savedTabs.read(yield* storage.read(join(each.dir, savedTabs.name)))
			const splits = new Map<string, { tabs: Array<TabId>; sizes: Array<number> }>()
			/** The tab the profile showed when it was saved, or else its first: the one it shows again. */
			let first: TabId | undefined
			let marked: TabId | undefined
			const entries = saved.map((entry) => {
				if (!isSavedTab(entry)) return entry
				const open = addTab(each, entry.zone, entry, Infinity)
				if (entry.lastShown !== undefined) open.lastShown = entry.lastShown
				// It wakes where it was, with its Back and Forward.
				if (entry.history !== undefined)
					open.history = { entries: [...entry.history.entries], index: entry.history.index }
				const tab = open.id
				first ??= tab
				if (entry.active === true) marked ??= tab
				// A Today tab's group comes back with it, its tabs in the order they were saved.
				if (entry.group !== undefined && entry.zone === "Today") {
					const { id, name, color, collapsed } = entry.group
					const known = groups.find((group) => group.id === id)
					groups =
						known === undefined
							? [...groups, { id: GroupId.make(id), name, color, collapsed, tabs: [tab] }]
							: groups.map((group) =>
									group === known ? { ...group, tabs: [...group.tabs, tab] } : group,
								)
				}
				// A split comes back as one, its tabs in the order they were saved. Favorites are never in one.
				if (entry.split !== undefined && entry.zone !== "Favorite" && entry.group === undefined) {
					const split = splits.get(entry.split.id) ?? { tabs: [], sizes: [] }
					split.tabs.push(tab)
					split.sizes.push(entry.split.size)
					splits.set(entry.split.id, split)
				}
				return { kind: "Tab" as const, tab, zone: entry.zone, folder: entry.folder }
			})
			each.splits = [...splits].flatMap(([id, split]) => {
				const kept = split.tabs.slice(0, MAX_SPLIT_TABS)
				const sizes = normalSizes(split.sizes.slice(0, kept.length), kept.length)
				return kept.length < 2 ? [] : [{ id: SplitId.make(id), tabs: kept, sizes }]
			})
			each.pinnedTree = treeOfSaved(entries)
			settlePinned(each)
			each.savedSnapshot = savedTabs.write(saved)
			const closed = savedClosedTabs.read(yield* storage.read(join(each.dir, savedClosedTabs.name)))
			each.closed = closed.map(({ history, ...tab }) => ({
				...tab,
				history:
					history === undefined ? null : { entries: [...history.entries], index: history.index },
			}))
			each.closedSnapshot = savedClosedTabs.write(closed)
			each.activeTabId ??= marked ?? first ?? null
			// The tab on screen may have come back in a split, whose other panes show with it.
			if (each === profile && each.activeTabId !== null) select(each.activeTabId)
			else publish()
		}
		restoring = false

		yield* Effect.sleep(SLEEP_CHECK_MS).pipe(
			Effect.andThen(Effect.sync(sleepIdleTabs)),
			Effect.forever,
			Effect.forkScoped,
		)
		yield* Effect.sleep(ARCHIVE_CHECK_MS).pipe(
			Effect.andThen(Effect.sync(archiveIdleTabs)),
			Effect.forever,
			Effect.forkScoped,
		)
		// Read at once, then again every few minutes, for as long as the browser runs.
		yield* fetchLiveFolders.pipe(Effect.repeat(Schedule.spaced(LIVE_FOLDER_REFRESH)), Effect.forkScoped)
		// Back from another app, the folders catch up on what changed meanwhile.
		window.on("focus", () => {
			if (performance.now() - liveFoldersReadAt > LIVE_FOLDER_STALE_MS) refreshLiveFolders()
			// The user may have changed the default browser in System Settings meanwhile, or confirmed Bark.
			refreshDefaultBrowser()
		})
		// A change saved on a delay is written before the browser quits.
		app.on("before-quit", () => {
			save(writeFileSync)
			saveHistory(writeFileSync)
		})
		if (profile.order.length === 0) openTab(profile, START_URL, true, "Today")
		// Links from other apps, the one that launched Bark first, each in a Little Arc of its own.
		incomingLinks.take(openLittleArc)

		const cycle = (step: number) => {
			const { order, activeTabId } = profile
			if (activeTabId === null || order.length === 0) return
			const at = order.findIndex((placed) => placed.id === activeTabId)
			const next = order[(at + step + order.length) % order.length]
			if (next !== undefined) select(next.id)
		}

		/** Sends the active tab to `zone`, or back to Today when it is already there. */
		const toggleActiveZone = (zone: TabZone) => {
			const placed = profile.activeTabId === null ? undefined : placeOf(profile.activeTabId)
			if (placed !== undefined) move(placed.id, placed.zone === zone ? "Today" : zone, Infinity)
		}

		/**
		 * The theme editor and the downloads open from the sidebar's foot, so each brings the sidebar back if
		 * it is hidden.
		 */
		const runFootAction = (id: "EditTheme" | "ImportArcThemes" | "ShowDownloads") => {
			const opening =
				id === "ImportArcThemes" ||
				(id === "EditTheme" && overlay?._tag !== "ThemeEditor") ||
				(id === "ShowDownloads" && !(overlay?._tag === "Downloads" && overlay.expanded))
			if (opening && !sidebarVisible) toggleSidebar()
			Match.value(id).pipe(
				Match.when("EditTheme", toggleThemeEditor),
				Match.when("ImportArcThemes", () => void runFork(importArcThemes)),
				Match.when("ShowDownloads", () => openDownloads(null, true)),
				Match.exhaustive,
			)
		}

		/**
		 * Runs an action the user asked for, from the app menu, the sidebar or the palette. In a Little Arc a
		 * page's shortcuts act on its page, and any other brings the main window forward; over Peek they act
		 * on the page in Peek, and ⌘W closes it. Agents' actions (`runAction`) always go to the main window.
		 */
		const runUserAction = (id: ActionId): void => {
			const little = focusedLittleArc()
			if (little !== undefined) {
				// ⌘O, as in Arc: the page moves into the main window as a tab.
				if (id === "OpenInTab") return openLittleArcInWindow(little.id)
				if (id === "CopyUrl") return copyLittleArcUrl(little, "CopiedUrl")
				if (id === "CopyMarkdownUrl") return copyLittleArcUrl(little, "CopiedMarkdownUrl")
				if (isPageAction(id))
					return runPageAction(little.view.webContents, id, () => little.window.close())
				window.show()
				window.focus()
			} else if (overlay?._tag === "Peek" && peek !== null && isPageAction(id)) {
				return runPageAction(peek.view.webContents, id, closeOverlay)
			}
			runAction(id)
		}

		/** Runs one of the browser's actions on the main window and its active tab. */
		const runAction = (id: ActionId): void => {
			if (!actionAvailable(id, state())) return
			// Any action but the two that open the palette ends it, as picking the action in it would. The
			// site controls stay, showing what the action did to the site.
			if (id !== "NewTab" && id !== "OpenLocation" && id !== "SplitView" && overlay?._tag === "Palette")
				closeOverlay()
			const tab = active()
			Match.value(id).pipe(
				Match.when("NewTab", () => openPalette("NewTab")),
				Match.when("OpenLocation", () => openPalette("CurrentTab")),
				Match.when("CloseTab", () => {
					if (profile.activeTabId !== null) closeAsking(profile.activeTabId)
				}),
				Match.when("ReopenClosedTab", reopenClosedTab),
				Match.when("OpenInTab", openPeekInTab),
				Match.when("DuplicateTab", () => {
					if (tab !== undefined) openTab(profile, tab.getURL(), true, "Today")
				}),
				Match.when("CopyUrl", () => {
					if (tab === undefined) return
					clipboard.writeText(tab.getURL())
					showToast("CopiedUrl")
				}),
				Match.when("CopyMarkdownUrl", () => {
					if (tab === undefined) return
					clipboard.writeText(markdownLink(tab.getTitle(), tab.getURL()))
					showToast("CopiedMarkdownUrl")
				}),
				Match.when("Reload", () => tab?.reload()),
				Match.when("ReloadWithoutCache", () => tab?.reloadIgnoringCache()),
				Match.whenOr("GoBack", "GoForward", (way) =>
					way === "GoBack" ? tab?.navigationHistory.goBack() : tab?.navigationHistory.goForward(),
				),
				Match.whenOr("NextTab", "PreviousTab", (step) => cycle(step === "NextTab" ? 1 : -1)),
				// Cmd+D: pins a Today tab, and sends a Pinned one back to Today.
				Match.when("TogglePin", () => toggleActiveZone("Pinned")),
				Match.when("ToggleFavorite", () => toggleActiveZone("Favorite")),
				// Cleared, the Today tabs go to the Archive, where they can be found again. As in Arc, the tab in
				// front stays, and with it the rest of its split.
				Match.when("ClearToday", () =>
					archive(
						profile,
						clearedToday(profile.order, profile.splits, profile.activeTabId).map(
							(placed) => placed.id,
						),
						"Cleared",
					),
				),
				Match.when("ShowArchive", toggleArchive),
				Match.when("NewProfile", newProfile),
				Match.whenOr("NextProfile", "PreviousProfile", (step) =>
					stepProfile(step === "NextProfile" ? 1 : -1),
				),
				// A pipe takes twenty steps, and there are more actions than that: the window's own follow.
				(matcher) =>
					matcher.pipe(
						Match.when("ToggleSidebar", toggleSidebar),
						Match.when("ResetSidebarWidth", () => {
							resize(SIDEBAR_WIDTH)
							saveLayout()
						}),
						Match.whenOr("EditTheme", "ImportArcThemes", "ShowDownloads", runFootAction),
						Match.when("ToggleFullScreen", () => window.setFullScreen(!window.isFullScreen())),
						Match.when("PictureInPicture", () => {
							const id = profile.activeTabId
							if (tab === undefined || id === null) return
							autoPictured.delete(id)
							void runFork(togglePictureInPicture(tab))
						}),
						Match.whenOr("OpenDevTools", "OpenUiDevTools", (tools) =>
							tools === "OpenDevTools"
								? tab?.openDevTools()
								: ui.webContents.openDevTools({ mode: "detach" }),
						),
						Match.when("ImportFromArc", openArcImport),
						Match.when("ToggleAgentControl", toggleAgentControl),
						Match.when("InstallCommandLineTool", installCommandLineTool),
						Match.when("NewPullRequestsFolder", () =>
							addLiveFolder(profile, "GitHubPullRequests"),
						),
						Match.when("NewFolder", newFolder),
						Match.when("PlayIntro", () => openOverlay(Overlay.cases.Intro.make({}))),
						Match.when("FindInPage", openFind),
						Match.whenOr("FindNext", "FindPrevious", (way) => findAgain(way === "FindNext")),
						Match.when("MakeDefaultBrowser", makeDefaultBrowser),
						// The sidebar's foot says how the check goes, or has Restart to Update, so it shows.
						Match.when("CheckForUpdates", () => {
							if (!sidebarVisible) toggleSidebar()
							updater.check()
						}),
						Match.when("RestartToUpdate", updater.restart),
						// ⌃⇧=: the palette picks what opens beside the page, a new tab or an open one.
						Match.when("SplitView", () => openPalette("Split")),
						Match.when("SeparateSplit", () => {
							const split =
								profile.activeTabId === null ? undefined : splitWith(profile.activeTabId)
							if (split !== undefined) separateSplit(profile, split.id)
						}),
						// And the page's own and the shortcuts sheet, past the twenty steps of this one.
						(pageMatcher) =>
							pageMatcher.pipe(
								Match.when("ZoomIn", () => zoomSite("In")),
								Match.when("ZoomOut", () => zoomSite("Out")),
								Match.when("ActualSize", () => zoomSite("Reset")),
								Match.when("ViewSource", () => {
									if (tab !== undefined && originOf(tab.getURL()) !== null)
										openTab(profile, `view-source:${tab.getURL()}`, true, "Today")
								}),
								Match.when("Print", () => tab?.print()),
								Match.when("ShowShortcuts", toggleShortcuts),
								Match.when("TakeScreenshot", () => {
									void runFork(
										captureSite.pipe(
											Effect.andThen((taken) =>
												taken
													? Effect.sync(() => showToast("CopiedScreenshot"))
													: Effect.void,
											),
										),
									)
								}),
								Match.exhaustive,
							),
					),
			)
		}

		return {
			runAction,
			/** Runs an action from the app menu: on a Little Arc's or Peek's page when that is in front. */
			runUserAction,
			run,
			state,
			window,
			/** The UI's page, where the extensions' toolbar buttons are clicked (`control/popups.ts`). */
			uiContents: ui.webContents,
			contentsOf,
			activeTabId: () => profile.activeTabId,
			/** Opens a tab in the profile on screen and gives its id; `run(OpenTab)` cannot. */
			openTab: (url: string, activate: boolean, zone: TabZone) =>
				openTab(profile, url, activate, zone).id,
			select,
			/** Selects the tab at `index` in the sidebar's order, or from its end when negative (⌘1 to ⌘9). */
			selectTabAt: (index: number) => {
				const placed = profile.order.at(index)
				if (placed !== undefined) select(placed.id)
			},
			/** Shows the profile at `index` in the sidebar's order (⌃1 to ⌃9). */
			selectProfileAt: (index: number) => {
				const next = profiles[index]
				if (next !== undefined) selectProfile(next)
			},
			/** An agent's close: its tabs stay out of the ones ⇧⌘T brings back. */
			close: (id: TabId) => close(id, false),
			/**
			 * Does what an agent asked for. The tabs it closes, one by one, by group or with an action, stay
			 * out of the ones ⇧⌘T brings back, which are the user's.
			 */
			forAgent: <A>(act: () => A): A => {
				actingForAgent = true
				try {
					return act()
				} finally {
					actingForAgent = false
				}
			},
			move,
			setSitePermission,
			zoomSite,
			setSiteMuted,
			/** The boosts of the profile on screen. */
			boosts: () => profile.boosts,
			saveBoost: (boost: Boost) => saveBoost(boost, profile),
			/** The boost for exactly `host` in the profile on screen, or a new, unsaved one. */
			boostForHost: (host: string) => boostForHost(host, profile),
			deleteBoost: (id: BoostId) => deleteBoost(id, profile),
			clearSiteData,
			setExtensionPinned,
			installExtension: (id: string) => installExtension(id, { session: profile.session }),
			uninstallExtension: (id: string) => profile.session.extensions.removeExtension(id),
			/** Whether a download from this page may go ahead; see `admitDownload`. */
			onDownload: (gate: (contents: Electron.WebContents) => Effect.Effect<boolean>) => {
				admitDownload = gate
			},
			setAgent,
			createGroup,
			addToGroup,
			ungroup,
			closeGroup,
			groupOf,
			/** Calls `listener` after every change to the state; gives back how to stop. */
			onChange: (listener: () => void) => {
				listeners.add(listener)
				return () => listeners.delete(listener)
			},
			/** Calls `listener` when the user presses Stop on the agents. */
			onStopAgents: (listener: () => void) => {
				stopListeners.add(listener)
				return () => stopListeners.delete(listener)
			},
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
