import { Effect } from "effect"
import { Menu } from "electron"
import { Browser } from "./browser.ts"

/**
 * The app menu. Its accelerators are the browser's keyboard shortcuts, and they work wherever focus is:
 * in the UI or in a tab.
 */
export const installMenu = Effect.gen(function* () {
	const browser = yield* Browser
	const menu = Menu.buildFromTemplate([
		{ role: "appMenu" },
		{
			label: "File",
			submenu: [
				{
					label: "New Tab",
					accelerator: "CmdOrCtrl+T",
					click: () => browser.askUi("OpenNewTabPrompt"),
				},
				{
					label: "Open Location…",
					accelerator: "CmdOrCtrl+L",
					click: () => browser.askUi("FocusAddress"),
				},
				{ type: "separator" },
				{ label: "Close Tab", accelerator: "CmdOrCtrl+W", click: browser.closeActive },
				{ label: "Copy URL", accelerator: "CmdOrCtrl+Shift+C", click: browser.copyActiveUrl },
			],
		},
		{ role: "editMenu" },
		{
			label: "View",
			submenu: [
				{ label: "Toggle Sidebar", accelerator: "CmdOrCtrl+S", click: browser.toggleSidebar },
				{ type: "separator" },
				{ label: "Reload", accelerator: "CmdOrCtrl+R", click: () => browser.active()?.reload() },
				{
					label: "Back",
					accelerator: "CmdOrCtrl+[",
					click: () => browser.active()?.navigationHistory.goBack(),
				},
				{
					label: "Forward",
					accelerator: "CmdOrCtrl+]",
					click: () => browser.active()?.navigationHistory.goForward(),
				},
				{ type: "separator" },
				{
					label: "Developer Tools",
					accelerator: "Alt+CmdOrCtrl+I",
					click: () => browser.active()?.openDevTools(),
				},
				{
					label: "Browser UI Developer Tools",
					accelerator: "Alt+Shift+CmdOrCtrl+I",
					click: browser.openUiDevTools,
				},
				{ type: "separator" },
				{ role: "togglefullscreen" },
			],
		},
		{
			label: "Tab",
			submenu: [
				{ label: "Next Tab", accelerator: "Ctrl+Tab", click: browser.nextTab },
				{ label: "Previous Tab", accelerator: "Ctrl+Shift+Tab", click: browser.previousTab },
				{ type: "separator" },
				{ label: "Pin / Unpin Tab", accelerator: "CmdOrCtrl+D", click: browser.togglePinActive },
			],
		},
		{ role: "windowMenu" },
	])
	Menu.setApplicationMenu(menu)
})
