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
	Reload: "CmdOrCtrl+R",
	GoBack: "CmdOrCtrl+[",
	GoForward: "CmdOrCtrl+]",
	NextTab: "Ctrl+Tab",
	PreviousTab: "Ctrl+Shift+Tab",
	TogglePin: "CmdOrCtrl+D",
	ToggleFavorite: undefined,
	ClearToday: undefined,
	ShowArchive: undefined,
	NewProfile: undefined,
	NextProfile: "Alt+CmdOrCtrl+Right",
	PreviousProfile: "Alt+CmdOrCtrl+Left",
	ToggleSidebar: "CmdOrCtrl+S",
	ResetSidebarWidth: undefined,
	EditTheme: undefined,
	ImportArcThemes: undefined,
	ShowDownloads: "CmdOrCtrl+Shift+J",
	PlayIntro: undefined,
	ToggleFullScreen: "Ctrl+Cmd+F",
	PictureInPicture: "Alt+CmdOrCtrl+P",
	OpenDevTools: "Alt+CmdOrCtrl+I",
	OpenUiDevTools: "Alt+Shift+CmdOrCtrl+I",
	ImportFromArc: undefined,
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

/**
 * The app menu. Its accelerators are the browser's keyboard shortcuts, and they work wherever focus is:
 * in the UI, in a tab or in the command palette.
 */
export const installMenu = Effect.gen(function* () {
	const browser = yield* Browser
	const item = (id: ActionId): MenuItemConstructorOptions => ({
		label: actionOf(id).title,
		accelerator: ACCELERATORS[id],
		click: () => browser.runUserAction(id),
	})
	const menu = Menu.buildFromTemplate([
		// The standard app menu, written out to hold Check for Updates… under About, as macOS apps do.
		{
			role: "appMenu",
			submenu: [
				{ role: "about" },
				item("CheckForUpdates"),
				separator,
				{ role: "services" },
				separator,
				{ role: "hide" },
				{ role: "hideOthers" },
				{ role: "unhide" },
				separator,
				{ role: "quit" },
			],
		},
		{
			label: "File",
			submenu: [
				item("NewTab"),
				item("OpenLocation"),
				separator,
				item("CloseTab"),
				item("ReopenClosedTab"),
				item("DuplicateTab"),
				item("CopyUrl"),
				separator,
				item("ImportFromArc"),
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
				separator,
				item("EditTheme"),
				item("ImportArcThemes"),
				separator,
				item("ShowDownloads"),
				separator,
				item("Reload"),
				item("GoBack"),
				item("GoForward"),
				separator,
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
			submenu: [item("NextProfile"), item("PreviousProfile"), separator, item("NewProfile")],
		},
		{ role: "windowMenu" },
		{ role: "help", submenu: [item("PlayIntro")] },
	])
	Menu.setApplicationMenu(menu)
})
