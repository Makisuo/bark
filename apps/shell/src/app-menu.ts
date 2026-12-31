/**
 * The app's menus: the macOS menu bar under Rune (`native/macos/Menu.swift`), and off macOS the menu button in
 * the unified top bar, which Bark draws as its own menus (`drawnAppMenu`).
 *
 * The menu bar's are built from the browser's actions
 * (`ACTIONS`) and sent to the native process whole, again whenever what they show changes. An action this
 * host cannot run is left out; one it cannot run now shows dimmed.
 *
 * Their shortcuts are the user's (`shortcutOf`), shown, and are the keyboard's (`shortcut` in `AppHost.swift` and
 * `KeyMenu` in `Menu.swift`), which runs each once: the menu bar's items never act on a key themselves. Picking an
 * item runs its action as its shortcut would.
 */
import {
	type ActionId,
	actionAvailable,
	actionOf,
	actionSupported,
	actionTitle,
	type AppMenu,
	type BrowserState,
	shortcutOf,
} from "@bark/protocol"
import { MenuItem } from "@bark/engine/desktop"
import { Effect, Match } from "effect"

/** What AppKit does itself, by the name `Menu.swift` knows it by. */
type Role =
	| "about"
	| "services"
	| "hide"
	| "hideOthers"
	| "unhide"
	| "quit"
	| "undo"
	| "redo"
	| "cut"
	| "copy"
	| "paste"
	| "pasteAndMatchStyle"
	| "delete"
	| "selectAll"
	| "startSpeaking"
	| "stopSpeaking"
	| "minimize"
	| "zoom"
	| "front"

export type NativeMenuItem =
	| {
			readonly kind: "action"
			readonly action: ActionId
			readonly title: string
			readonly shortcut: string | null
			readonly enabled: boolean
	  }
	/** Goes to the tab or the profile at `index` in the sidebar (-1 is the last), as ⌘1 to ⌘9 and ⌃1 to ⌃9 do. */
	| {
			readonly kind: "select"
			readonly target: "tab" | "profile"
			readonly index: number
			readonly title: string
			readonly shortcut: string
			readonly checked: boolean
	  }
	/** Clicks an extension's toolbar button, as in Arc. `icon` is its picture, a PNG in base64. */
	| { readonly kind: "extension"; readonly id: string; readonly title: string; readonly icon?: string }
	| { readonly kind: "role"; readonly role: Role; readonly title: string; readonly shortcut: string | null }
	| { readonly kind: "submenu"; readonly title: string; readonly items: ReadonlyArray<NativeMenuItem> }
	| { readonly kind: "separator" }

/** `special` is the menu AppKit keeps as the app's, its windows' or its help's. */
export interface NativeMenu {
	readonly title: string
	readonly special?: "app" | "window" | "help"
	readonly items: ReadonlyArray<NativeMenuItem>
}

const separator: NativeMenuItem = { kind: "separator" }
const role = (name: Role, title: string, shortcut: string | null = null): NativeMenuItem => ({
	kind: "role",
	role: name,
	title,
	shortcut,
})

/** As in Arc: ⌘1 to ⌘8 go to the tab at that place in the sidebar, and ⌘9 to the last one. */
const TAB_SHORTCUTS = 8
/** And ⌃1 to ⌃9 go to the profile at that place, as Arc's do to its spaces. */
const PROFILE_SHORTCUTS = 9

/** Without separators at either end or two together, which a left-out action would leave. */
const tidy = (items: ReadonlyArray<NativeMenuItem>): ReadonlyArray<NativeMenuItem> => {
	const kept: Array<NativeMenuItem> = []
	for (const item of items)
		if (item.kind !== "separator" || (kept.length > 0 && kept.at(-1)?.kind !== "separator"))
			kept.push(item)
	return kept.at(-1)?.kind === "separator" ? kept.slice(0, -1) : kept
}

/**
 * The app's menus as the menu bar shows them for `state`. Bark's own menu is first. `iconOf` is an
 * extension's picture, where the menu shows them.
 */
export const appMenuOf = (
	state: BrowserState,
	iconOf: (id: string, version: string) => string | undefined = () => undefined,
): ReadonlyArray<NativeMenu> => {
	const item = (id: ActionId, title?: string): ReadonlyArray<NativeMenuItem> =>
		actionSupported(id, state)
			? [
					{
						kind: "action",
						action: id,
						title: title ?? actionTitle(actionOf(id), state),
						shortcut: shortcutOf(id, state.keyBindings),
						enabled: actionAvailable(id, state),
					},
				]
			: []
	const submenu = (title: string, items: ReadonlyArray<NativeMenuItem>): ReadonlyArray<NativeMenuItem> => {
		const shown = tidy(items)
		return shown.length === 0 ? [] : [{ kind: "submenu", title, items: shown }]
	}
	const tabs: ReadonlyArray<NativeMenuItem> = [
		...Array.from({ length: TAB_SHORTCUTS }, (_, index): NativeMenuItem => ({
			kind: "select",
			target: "tab",
			index,
			title: `Tab ${index + 1}`,
			shortcut: `⌘${index + 1}`,
			checked: false,
		})),
		{ kind: "select", target: "tab", index: -1, title: "Last Tab", shortcut: "⌘9", checked: false },
	]
	const profiles = state.profiles.slice(0, PROFILE_SHORTCUTS).map((each, index): NativeMenuItem => ({
		kind: "select",
		target: "profile",
		index,
		title: each.name,
		shortcut: `⌃${index + 1}`,
		checked: each.id === state.activeProfileId,
	}))
	const extensions = state.extensions
		.toSorted((a, b) => a.name.localeCompare(b.name))
		.map(({ id, name, version }): NativeMenuItem => {
			const icon = iconOf(id, version)
			return { kind: "extension", id, title: name, ...(icon !== undefined && { icon }) }
		})
	const menus: ReadonlyArray<NativeMenu> = [
		{
			title: "Bark",
			special: "app",
			items: [
				role("about", "About Bark"),
				...item("CheckForUpdates"),
				...item("RestartToUpdate"),
				separator,
				...item("ShowSettings"),
				...item("ChangeAppIcon"),
				...item("ClearBrowsingData"),
				...item("MakeDefaultBrowser"),
				separator,
				role("services", "Services"),
				separator,
				role("hide", "Hide Bark", "⌘H"),
				role("hideOthers", "Hide Others", "⌥⌘H"),
				role("unhide", "Show All"),
				separator,
				// Not straight to `terminate:` unasked: ⌘Q asks first, as Arc does (`Leaving` in `AppHost.swift`).
				role("quit", "Quit Bark", "⌘Q"),
			],
		},
		{
			title: "File",
			items: [
				...item("NewTab"),
				...item("NewLittleArc"),
				...item("NewPrivateProfile"),
				...item("OpenLocation"),
				separator,
				...item("CloseTab"),
				...item("ReopenClosedTab"),
				...item("DuplicateTab"),
				...item("CopyUrl"),
				...item("CopyMarkdownUrl"),
				...item("CopyCleanUrl"),
				...item("TakeScreenshot"),
				...item("OpenInTab"),
				separator,
				...item("Print"),
				separator,
				...item("ImportFromArc"),
				...item("ImportBookmarks"),
			],
		},
		{
			title: "Edit",
			items: [
				role("undo", "Undo", "⌘Z"),
				role("redo", "Redo", "⇧⌘Z"),
				separator,
				role("cut", "Cut", "⌘X"),
				role("copy", "Copy", "⌘C"),
				role("paste", "Paste", "⌘V"),
				role("pasteAndMatchStyle", "Paste and Match Style", "⌥⇧⌘V"),
				...item("PasteAndGo"),
				role("delete", "Delete"),
				role("selectAll", "Select All", "⌘A"),
				separator,
				...submenu("Find", [...item("FindInPage"), ...item("FindNext"), ...item("FindPrevious")]),
				separator,
				...submenu("Speech", [
					role("startSpeaking", "Start Speaking"),
					role("stopSpeaking", "Stop Speaking"),
				]),
			],
		},
		{
			title: "View",
			items: [
				...item("ToggleSidebar"),
				...item("ResetSidebarWidth"),
				...item("SwitchAddressBar"),
				separator,
				...item("EditTheme"),
				...item("ImportArcThemes"),
				separator,
				...item("ShowDownloads"),
				separator,
				...item("Reload"),
				...item("ReloadWithoutCache"),
				...item("ClearCacheAndReload"),
				...item("ClearCache"),
				...item("StopLoading"),
				...item("GoBack"),
				...item("GoForward"),
				separator,
				...item("ActualSize"),
				...item("ZoomIn"),
				...item("ZoomOut"),
				separator,
				...item("ViewSource"),
				...item("OpenDevTools"),
				...item("OpenUiDevTools"),
				...item("ToggleAgentControl"),
				...item("InstallCommandLineTool"),
				separator,
				...item("PictureInPicture"),
				...item("ToggleMute"),
				...item("PauseAllMedia"),
				...item("ToggleFullScreen"),
			],
		},
		// Arc's order: its spaces, which are Bark's profiles, then its tabs, its Archive and extensions.
		{
			title: "Profiles",
			items: [
				...item("NextProfile"),
				...item("PreviousProfile"),
				...submenu("Go to Profile", profiles),
				separator,
				...item("NewProfile"),
				...item("NewPrivateProfile"),
				...item("ClosePrivateProfile"),
			],
		},
		{
			title: "Tabs",
			items: [
				...item("NextTab"),
				...item("PreviousTab"),
				...item("RecentTab"),
				...submenu("Go to Tab", tabs),
				separator,
				...item("TogglePin"),
				...item("ToggleFavorite"),
				separator,
				...item("NewFolder"),
				...item("SplitView"),
				...item("SeparateSplit"),
				...item("FlipSplit"),
				...item("ExpandSplitPane"),
				...item("CloseSplitPane"),
				separator,
				...item("NewPullRequestsFolder"),
			],
		},
		{
			title: "Archive",
			items: [
				...item("ShowHistory"),
				...item("ShowArchive", "Show Archive"),
				separator,
				...item("ClearToday"),
			],
		},
		{
			title: "Extensions",
			items: [...extensions, separator, ...item("AddExtension"), ...item("ManageExtensions")],
		},
		{
			title: "Window",
			special: "window",
			items: [
				role("minimize", "Minimize", "⌘M"),
				role("zoom", "Zoom"),
				separator,
				role("front", "Bring All to Front"),
			],
		},
		{
			title: "Help",
			special: "help",
			items: [
				...item("ShowShortcuts"),
				...item("SendFeedback"),
				separator,
				...item("ShowOnboarding"),
				...item("PlayIntro"),
				separator,
				...item("OpenWebsite"),
				...item("OpenSourceCode"),
			],
		},
	]
	return menus.flatMap((menu) => {
		const items = tidy(menu.items)
		return items.length === 0 ? [] : [{ ...menu, items }]
	})
}

/** What the drawn menus' items do: the actions, and what macOS's own roles do for the menu bar. */
export interface AppMenuRuns {
	readonly action: (id: ActionId) => void
	readonly select: (target: "tab" | "profile", index: number) => void
	readonly extension: (id: string) => void
	readonly minimize: () => void
	readonly zoom: () => void
	readonly quit: () => void
}

/**
 * The app's menus where the system draws none, as Bark's own: `menu`'s items, or with `null` every menu, each
 * as a submenu. There is no Bark menu there, so its items are in File and Help. The editing roles are left
 * out: they act on the field or page with the keyboard, which a drawn menu takes as it opens.
 */
export const drawnAppMenu = (
	state: BrowserState,
	menu: AppMenu | null,
	runs: AppMenuRuns,
): ReadonlyArray<MenuItem> => {
	/** What a role of macOS's does here, for those that do anything. */
	const roleRun = (name: Role): (() => void) | undefined =>
		Match.value(name).pipe(
			Match.when("minimize", () => runs.minimize),
			Match.when("zoom", () => runs.zoom),
			Match.when("quit", () => runs.quit),
			Match.orElse(() => undefined),
		)
	const menus = appMenuOf(state)
	const own = menus.find(({ special }) => special === "app")?.items ?? []
	const ownActions = (...ids: ReadonlyArray<ActionId>) =>
		own.filter((item) => item.kind === "action" && ids.includes(item.action))
	const itemsOf = ({ title, items }: NativeMenu): ReadonlyArray<NativeMenuItem> => {
		if (title === "File")
			return [
				...items,
				separator,
				...ownActions("ShowSettings", "ClearBrowsingData", "MakeDefaultBrowser"),
				separator,
				role("quit", "Quit Bark"),
			]
		if (title === "Help")
			return [...items, separator, ...ownActions("CheckForUpdates", "RestartToUpdate")]
		return items
	}
	/** What does something here, and the separators that still part something once the rest is gone. */
	const usable = (items: ReadonlyArray<NativeMenuItem>): ReadonlyArray<NativeMenuItem> =>
		tidy(
			items.flatMap((item): ReadonlyArray<NativeMenuItem> => {
				if (item.kind === "role") return roleRun(item.role) === undefined ? [] : [item]
				if (item.kind !== "submenu") return [item]
				const inner = usable(item.items)
				return inner.length === 0 ? [] : [{ ...item, items: inner }]
			}),
		)
	const drawnItem = (item: NativeMenuItem): MenuItem =>
		Match.value(item).pipe(
			Match.when({ kind: "separator" }, () => MenuItem.Separator()),
			Match.when({ kind: "submenu" }, ({ title, items }) =>
				MenuItem.Submenu({ label: title, items: items.map(drawnItem) }),
			),
			Match.when({ kind: "role" }, ({ role: name, title }) =>
				MenuItem.Action({ label: title, run: () => roleRun(name)?.() }),
			),
			Match.when({ kind: "action" }, ({ action, title, enabled }) =>
				MenuItem.Action({ label: title, enabled, run: () => runs.action(action) }),
			),
			Match.when({ kind: "extension" }, ({ id, title }) =>
				MenuItem.Action({ label: title, run: () => runs.extension(id) }),
			),
			Match.when({ kind: "select" }, ({ target, index, title, checked }) => {
				const run = () => runs.select(target, index)
				// A tab's place is not a choice among several, as the profile on screen is.
				return target === "profile"
					? MenuItem.Action({ label: title, checked, run })
					: MenuItem.Action({ label: title, run })
			}),
			Match.exhaustive,
		)
	const drawn = (items: ReadonlyArray<NativeMenuItem>) => usable(items).map(drawnItem)
	const shown = menus.filter(({ special }) => special !== "app")
	if (menu !== null) return drawn(shown.filter(({ title }) => title === menu).flatMap(itemsOf))
	return shown.flatMap((each) => {
		const items = drawn(itemsOf(each))
		return items.length === 0 ? [] : [MenuItem.Submenu({ label: each.title, items })]
	})
}

/** What the menu bar shows of the browser. */
export interface MenuBrowser {
	readonly state: () => BrowserState
	readonly onChange: (listener: () => void) => () => void
	/** A PNG of an extension's icon, at least `size` pixels square, of the profile on screen's. */
	readonly extensionIcon: (id: string, size: number) => Uint8Array | undefined
}

/** An extension's icon in the menu bar is 16 points, drawn from one twice that in pixels. */
const EXTENSION_ICON_PIXELS = 32

/**
 * Keeps the menu bar as the browser is: `write` sends the native process a line. It is sent once now, and
 * again only when what it shows changed.
 */
export const installAppMenu = (browser: MenuBrowser, write: (line: string) => void) =>
	Effect.gen(function* () {
		let shown = ""
		/** The pictures of the extensions in the menu, by id and version, read from disk once each. */
		let pictures: ReadonlyMap<string, string | undefined> = new Map()
		const send = () => {
			const kept = new Map<string, string | undefined>()
			const iconOf = (id: string, version: string) => {
				const key = `${id}@${version}`
				const png = pictures.has(key) ? undefined : browser.extensionIcon(id, EXTENSION_ICON_PIXELS)
				const picture = pictures.get(key) ?? (png && Buffer.from(png).toString("base64"))
				kept.set(key, picture)
				return picture
			}
			const menus = JSON.stringify(appMenuOf(browser.state(), iconOf))
			pictures = kept
			if (menus === shown) return
			shown = menus
			write(`{"op":"appMenu","id":0,"menus":${menus}}`)
		}
		send()
		const stop = browser.onChange(send)
		yield* Effect.addFinalizer(() => Effect.sync(stop))
	})
