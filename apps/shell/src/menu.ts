import { type ActionId, actionOf } from "@bark/protocol"
import { Effect } from "effect"
import { Menu, type MenuItemConstructorOptions } from "electron"
import { Browser } from "./browser.ts"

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
} satisfies Record<ActionId, string | undefined>

const separator: MenuItemConstructorOptions = { type: "separator" }

/** As in Arc: ⌘1 to ⌘8 go to the tab at that place in the sidebar, and ⌘9 to the last one. */
const TAB_SHORTCUTS = 8
/** And ⌃1 to ⌃9 go to the profile at that place, as Arc's do to its spaces. */
const PROFILE_SHORTCUTS = 9
const places = (count: number) => Array.from({ length: count }, (_, index) => index)

/**
 * The app menu. Its accelerators are the browser's keyboard shortcuts, and they work wherever focus is:
 * in the UI, in a tab or in the command palette.
 */
export const installMenu = Effect.gen(function* () {
	const browser = yield* Browser
	const item = (id: ActionId): MenuItemConstructorOptions => ({
		label: actionOf(id).title,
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
	const menu = Menu.buildFromTemplate([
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
		{
			label: "Tab",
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
				separator,
				item("ClearToday"),
				item("ShowArchive"),
			],
		},
		{
			label: "Profile",
			submenu: [
				item("NextProfile"),
				item("PreviousProfile"),
				{ label: "Go to Profile", submenu: profileItems },
				separator,
				item("NewProfile"),
				item("ClosePrivateProfile"),
			],
		},
		{ role: "windowMenu" },
		{
			role: "help",
			submenu: [item("ShowShortcuts"), separator, item("ShowOnboarding"), item("PlayIntro")],
		},
	])
	Menu.setApplicationMenu(menu)
})
