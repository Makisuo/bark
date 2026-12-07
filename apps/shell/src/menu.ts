import { type ActionId, actionOf, type BrowserState } from "@bark/protocol"
import { Effect } from "effect"
import { Menu, type MenuItemConstructorOptions, nativeImage } from "electron"
import { Browser } from "./browser.ts"
import { clickExtensionButton } from "./extension-button.ts"

/**
 * The browser's keyboard shortcuts, as Electron accelerators. The actions themselves, with their names
 * and how each shortcut is written for the user, are `ACTIONS` in `@bark/protocol`.
 */
const ACCELERATORS = {
	NewTab: "CmdOrCtrl+T",
	OpenLocation: "CmdOrCtrl+L",
	CloseTab: "CmdOrCtrl+W",
	ReopenClosedTab: "CmdOrCtrl+Shift+T",
	DuplicateTab: undefined,
	CopyUrl: "CmdOrCtrl+Shift+C",
	CopyMarkdownUrl: "Alt+Shift+CmdOrCtrl+C",
	OpenInTab: "CmdOrCtrl+O",
	Reload: "CmdOrCtrl+R",
	ReloadWithoutCache: "CmdOrCtrl+Shift+R",
	ClearCache: undefined,
	ClearCacheAndReload: "Alt+Shift+CmdOrCtrl+R",
	GoBack: "CmdOrCtrl+[",
	GoForward: "CmdOrCtrl+]",
	// ⌘= is the key under +, which macOS matches the menu's shortcut on; ⌘+ (with ⇧) is a hidden item in the View menu.
	ZoomIn: "CmdOrCtrl+=",
	ZoomOut: "CmdOrCtrl+-",
	ActualSize: "CmdOrCtrl+0",
	ViewSource: "Alt+CmdOrCtrl+U",
	Print: "CmdOrCtrl+P",
	TakeScreenshot: "CmdOrCtrl+Shift+2",
	NextTab: "Ctrl+Tab",
	PreviousTab: "Ctrl+Shift+Tab",
	TogglePin: "CmdOrCtrl+D",
	ToggleFavorite: undefined,
	ClearToday: undefined,
	ShowArchive: undefined,
	NewProfile: undefined,
	NewPrivateProfile: "Shift+CmdOrCtrl+N",
	ClosePrivateProfile: undefined,
	NextProfile: "Alt+CmdOrCtrl+Right",
	PreviousProfile: "Alt+CmdOrCtrl+Left",
	ToggleSidebar: "CmdOrCtrl+S",
	ResetSidebarWidth: undefined,
	SwitchAddressBar: undefined,
	EditTheme: undefined,
	ImportArcThemes: undefined,
	ShowDownloads: "CmdOrCtrl+Shift+J",
	PlayIntro: undefined,
	ShowOnboarding: undefined,
	ShowShortcuts: "CmdOrCtrl+/",
	ShowSettings: "CmdOrCtrl+,",
	ClearBrowsingData: "Shift+CmdOrCtrl+Backspace",
	ToggleFullScreen: "Ctrl+Cmd+F",
	PictureInPicture: "Alt+CmdOrCtrl+P",
	OpenDevTools: "Alt+CmdOrCtrl+I",
	OpenUiDevTools: "Alt+Shift+CmdOrCtrl+I",
	ImportFromArc: undefined,
	ImportBookmarks: undefined,
	ToggleAgentControl: undefined,
	InstallCommandLineTool: undefined,
	NewPullRequestsFolder: undefined,
	FindInPage: "CmdOrCtrl+F",
	FindNext: "CmdOrCtrl+G",
	FindPrevious: "Shift+CmdOrCtrl+G",
	MakeDefaultBrowser: undefined,
	NewFolder: "Alt+CmdOrCtrl+N",
	// ⌃⇧= types "+", which is the key macOS matches the menu's shortcut on.
	SplitView: "Ctrl+Plus",
	SeparateSplit: undefined,
	CheckForUpdates: undefined,
	RestartToUpdate: undefined,
	AddExtension: undefined,
	ManageExtensions: undefined,
} satisfies Record<ActionId, string | undefined>

const separator: MenuItemConstructorOptions = { type: "separator" }

/** As in Arc: ⌘1 to ⌘8 go to the tab at that place in the sidebar, and ⌘9 to the last one. */
const TAB_SHORTCUTS = 8
/** And ⌃1 to ⌃9 go to the profile at that place, as Arc's do to its spaces. */
const PROFILE_SHORTCUTS = 9
const places = (count: number) => Array.from({ length: count }, (_, index) => index)

/** An extension's icon in the Extensions menu, in points; it is drawn from one twice that in pixels. */
const EXTENSION_ICON_POINTS = 16

/** What the Extensions menu shows, which it is built again for when it changes. */
const extensionsKey = ({ partition, extensions }: BrowserState) =>
	JSON.stringify([partition, extensions.map(({ id, name }) => [id, name])])

/**
 * The app menu. Its accelerators are the browser's keyboard shortcuts, and they work wherever focus is:
 * in the UI, in a tab or in the command palette.
 */
export const installMenu = Effect.gen(function* () {
	const browser = yield* Browser
	const runFork = Effect.runForkWith(yield* Effect.context<never>())
	const item = (id: ActionId, label = actionOf(id).title): MenuItemConstructorOptions => ({
		label,
		accelerator: ACCELERATORS[id],
		click: () => browser.runUserAction(id, "Menu"),
	})
	const tabItems: Array<MenuItemConstructorOptions> = [
		...places(TAB_SHORTCUTS).map((index) => ({
			label: `Tab ${index + 1}`,
			accelerator: `CmdOrCtrl+${index + 1}`,
			click: () => browser.selectTabAt(index),
		})),
		{ label: "Last Tab", accelerator: "CmdOrCtrl+9", click: () => browser.selectTabAt(-1) },
	]
	const profileItems = places(PROFILE_SHORTCUTS).map((index): MenuItemConstructorOptions => ({
		label: `Profile ${index + 1}`,
		accelerator: `Ctrl+${index + 1}`,
		click: () => browser.selectProfileAt(index),
	}))
	/**
	 * As in Arc: the profile on screen's extensions by name, each with its icon, which click its toolbar
	 * button (its popup opens at the top right of the tab), then adding and managing them.
	 */
	const extensionsMenu = (state: BrowserState): MenuItemConstructorOptions => {
		const session = browser.session()
		const installed = state.extensions
			.toSorted((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
			.map(({ id, name }): MenuItemConstructorOptions => {
				const png = session.extensions.icon(id, EXTENSION_ICON_POINTS * 2)
				const clicked: MenuItemConstructorOptions = {
					label: name,
					click: () =>
						void runFork(
							clickExtensionButton(browser, state.partition, id).pipe(
								Effect.tapError(({ cause }) =>
									Effect.logWarning(`Could not click ${name}'s button`, cause),
								),
								Effect.ignore,
							),
						),
				}
				return png === undefined
					? clicked
					: {
							...clicked,
							icon: nativeImage.createFromBuffer(Buffer.from(png), { scaleFactor: 2 }),
						}
			})
		return {
			label: "Extensions",
			submenu: [
				...(installed.length > 0 ? installed : [{ label: "No Extensions", enabled: false }]),
				separator,
				item("AddExtension"),
				item("ManageExtensions"),
			],
		}
	}
	const build = (state: BrowserState) =>
		Menu.buildFromTemplate([
			// The standard app menu, written out to hold Check for Updates… under About and Settings… under
			// those, as macOS apps do.
			{
				role: "appMenu",
				submenu: [
					{ role: "about" },
					item("CheckForUpdates"),
					separator,
					item("ShowSettings"),
					item("ClearBrowsingData"),
					separator,
					{ role: "services" },
					separator,
					{ role: "hide" },
					{ role: "hideOthers" },
					{ role: "unhide" },
					separator,
					// Not the `quit` role: ⌘Q asks first, as Arc and Dia do (`requestQuit`).
					{ label: "Quit Bark", accelerator: "CmdOrCtrl+Q", click: () => browser.requestQuit() },
				],
			},
			{
				label: "File",
				submenu: [
					item("NewTab"),
					item("NewPrivateProfile"),
					item("OpenLocation"),
					separator,
					item("CloseTab"),
					item("ReopenClosedTab"),
					item("DuplicateTab"),
					item("CopyUrl"),
					item("CopyMarkdownUrl"),
					item("TakeScreenshot"),
					item("OpenInTab"),
					separator,
					item("Print"),
					separator,
					item("ImportFromArc"),
					item("ImportBookmarks"),
					item("MakeDefaultBrowser"),
				],
			},
			// The standard Edit menu, written out to hold Find as macOS apps do.
			{
				label: "Edit",
				submenu: [
					{ role: "undo" },
					{ role: "redo" },
					separator,
					{ role: "cut" },
					{ role: "copy" },
					{ role: "paste" },
					{ role: "pasteAndMatchStyle" },
					{ role: "delete" },
					{ role: "selectAll" },
					separator,
					{ label: "Find", submenu: [item("FindInPage"), item("FindNext"), item("FindPrevious")] },
					separator,
					{ label: "Speech", submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }] },
				],
			},
			{
				label: "View",
				submenu: [
					item("ToggleSidebar"),
					item("ResetSidebarWidth"),
					item("SwitchAddressBar"),
					separator,
					item("EditTheme"),
					item("ImportArcThemes"),
					separator,
					item("ShowDownloads"),
					separator,
					item("Reload"),
					item("ReloadWithoutCache"),
					item("ClearCacheAndReload"),
					item("GoBack"),
					item("GoForward"),
					separator,
					item("ActualSize"),
					item("ZoomIn"),
					// ⌘+ typed with ⇧ zooms in too, as in every browser; the menu shows ⌘= once.
					{
						...item("ZoomIn"),
						accelerator: "CmdOrCtrl+Plus",
						visible: false,
						acceleratorWorksWhenHidden: true,
					},
					item("ZoomOut"),
					separator,
					item("ViewSource"),
					item("OpenDevTools"),
					item("OpenUiDevTools"),
					item("ToggleAgentControl"),
					item("InstallCommandLineTool"),
					separator,
					item("PictureInPicture"),
					item("ToggleFullScreen"),
				],
			},
			// Arc's order: its spaces, which are Bark's profiles, then its tabs, Archive and extensions.
			{
				label: "Profiles",
				submenu: [
					item("NextProfile"),
					item("PreviousProfile"),
					{ label: "Go to Profile", submenu: profileItems },
					separator,
					item("NewProfile"),
					item("ClosePrivateProfile"),
				],
			},
			{
				label: "Tabs",
				submenu: [
					item("NextTab"),
					item("PreviousTab"),
					{ label: "Go to Tab", submenu: tabItems },
					separator,
					item("TogglePin"),
					item("ToggleFavorite"),
					separator,
					item("NewFolder"),
					item("SplitView"),
					item("SeparateSplit"),
					separator,
					item("NewPullRequestsFolder"),
				],
			},
			{
				label: "Archive",
				submenu: [item("ShowArchive", "Show Archive"), separator, item("ClearToday")],
			},
			extensionsMenu(state),
			{ role: "windowMenu" },
			{
				role: "help",
				submenu: [item("ShowShortcuts"), separator, item("ShowOnboarding"), item("PlayIntro")],
			},
		])
	let shown = extensionsKey(browser.state())
	Menu.setApplicationMenu(build(browser.state()))
	// The Extensions menu follows the profile on screen, and what is installed in it.
	const stop = browser.onChange(() => {
		const state = browser.state()
		const key = extensionsKey(state)
		if (key === shown) return
		shown = key
		Menu.setApplicationMenu(build(state))
	})
	yield* Effect.addFinalizer(() => Effect.sync(stop))
})
