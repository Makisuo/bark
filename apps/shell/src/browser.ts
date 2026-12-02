/**
 * The browser: one window holding the UI's view (full size, under everything), the active tab's view
 * (right of the sidebar) and, while one is open, the overlay's view over both: the command palette or the
 * site controls. Tabs live in one persistent session, where Chrome extensions and the Chrome Web Store
 * are installed. The UI's two views get the whole `BrowserState` on every change and send back
 * `ShellCommand`s.
 */
import {
	actionAvailable,
	type ActionId,
	type BrowserState,
	Channel,
	Overlay,
	type PaletteMode,
	type PermissionSetting,
	type Rect,
	resolveInput,
	type Site,
	type SitePermission,
	type ZoomDirection,
	zoomed,
	ShellCommand,
	type Tab,
	TabId,
	TabZone,
	BrowserState as BrowserStateSchema,
	CONTENT_INSET,
	clampSidebarWidth,
	SIDEBAR_ANIMATION_MS,
	SIDEBAR_WIDTH,
	type Scheme,
	type ThemeId,
	ThemeId as ThemeIdSchema,
} from "@bark/protocol"
import { Context, Effect, Layer, Match, Option, Schema } from "effect"
import {
	app,
	BaseWindow,
	clipboard,
	ClipboardItem,
	dialog,
	ipcMain,
	Menu,
	MenuItem,
	type MenuItemConstructorOptions,
	nativeTheme,
	session,
	ShareMenu,
	WebContentsView,
} from "electron"
import { ElectronChromeExtensions } from "electron-chrome-extensions"
import { installChromeWebStore, installExtension } from "electron-chrome-web-store"
import { readFileSync, writeFile } from "node:fs"
import { join } from "node:path"
import { arcThemes } from "./arc-themes.ts"
import { sidebarEasing, tabBounds } from "./layout.ts"
import {
	decodeDecisions,
	encodeDecisions,
	originOf,
	permissionsAsked,
	permissionsFor,
	permits,
	withoutOrigin,
	withSetting,
} from "./permissions.ts"
import { moveTab, type Placed } from "./tabs.ts"
import {
	activeTheme,
	addThemes,
	allThemes,
	deleteTheme,
	editActiveTheme,
	NO_SAVED_THEMES,
	normalize,
	SavedThemes,
	selectTheme,
	setActiveThemeMode,
} from "./themes.ts"
import { chromeUserAgent } from "./user-agent.ts"

const PARTITION = "persist:bark"
const START_URL = "https://www.google.com"
const UI_URL = process.env.BARK_UI_URL
const UI_FILE = join(import.meta.dirname, "../../ui/dist/index.html")
/** The UI's build draws the overlays instead of the sidebar when it is loaded with this. */
const OVERLAY_QUERY = { view: "overlay" }
const PRELOAD = join(import.meta.dirname, "preload.cjs")
/**
 * How long a closed overlay's view may stay over the page waiting for the UI to say its exit is over
 * (`FinishedOverlayExit`, some 150ms in). Past it the view goes anyway, so a UI that never answers
 * cannot keep the page from being clicked.
 */
const OVERLAY_EXIT_DEADLINE_MS = 500
/** Chrome Web Store ids to install at startup if missing, comma separated: a dev and test convenience. */
const PREINSTALL = (process.env.BARK_EXTENSIONS ?? "").split(",").filter((id) => id !== "")

const encodeState = Schema.encodeSync(BrowserStateSchema)
const decodeCommand = Schema.decodeUnknownOption(ShellCommand)

/** The Favorites and Pinned tabs, saved so they come back on the next launch, as Arc's do. */
const SavedTabs = Schema.Array(Schema.Struct({ url: Schema.String, zone: TabZone }))
const SavedTabsJson = Schema.fromJsonString(SavedTabs)
const decodeSavedTabs = Schema.decodeUnknownOption(SavedTabsJson)
const encodeSavedTabs = Schema.encodeSync(SavedTabsJson)
const savedTabsFile = () => join(app.getPath("userData"), "sidebar.json")

/** The sidebar's width and whether it shows, kept across launches. */
const SavedLayoutJson = Schema.fromJsonString(
	Schema.Struct({ sidebarWidth: Schema.Int, sidebarVisible: Schema.Boolean }),
)
const decodeSavedLayout = Schema.decodeUnknownOption(SavedLayoutJson)
const encodeSavedLayout = Schema.encodeSync(SavedLayoutJson)
const savedLayoutFile = () => join(app.getPath("userData"), "layout.json")

/** The extensions whose buttons show in the address bar, by id. */
const PinnedExtensionsJson = Schema.fromJsonString(Schema.Struct({ pinned: Schema.Array(Schema.String) }))
const decodePinnedExtensions = Schema.decodeUnknownOption(PinnedExtensionsJson)
const encodePinnedExtensions = Schema.encodeSync(PinnedExtensionsJson)
const pinnedExtensionsFile = () => join(app.getPath("userData"), "extensions.json")

/** What each site was allowed or refused in the site controls (`permissions.ts`). */
const sitePermissionsFile = () => join(app.getPath("userData"), "site-permissions.json")

/** The user's own and imported themes, and which one the window shows (`themes.ts`). */
const SavedThemesJson = Schema.fromJsonString(SavedThemes)
const decodeSavedThemes = Schema.decodeUnknownOption(SavedThemesJson)
const encodeSavedThemes = Schema.encodeSync(SavedThemesJson)
const savedThemesFile = () => join(app.getPath("userData"), "themes.json")
/** Where Arc keeps its spaces, and with them their themes. */
const arcSidebarFile = () => join(app.getPath("appData"), "Arc", "StorableSidebar.json")
/** Dragging on the theme editor edits the theme many times a second; it is written once it rests. */
const THEME_SAVE_DELAY_MS = 300

/** BOUNDARY: the file is whatever is on disk; a missing one reads as `undefined`. */
const readText = (file: string): string | undefined => {
	try {
		return readFileSync(file, "utf8")
	} catch {
		return undefined
	}
}

const readSavedThemes = (): SavedThemes => {
	const decoded = decodeSavedThemes(readText(savedThemesFile()))
	return decoded._tag === "Some" ? normalize(decoded.value) : NO_SAVED_THEMES
}

const readSavedTabs = (): typeof SavedTabs.Type => {
	const decoded = decodeSavedTabs(readText(savedTabsFile()))
	return decoded._tag === "Some" ? decoded.value : []
}

const readSavedLayout = () => {
	const decoded = decodeSavedLayout(readText(savedLayoutFile()))
	return decoded._tag === "Some"
		? { ...decoded.value, sidebarWidth: clampSidebarWidth(decoded.value.sidebarWidth) }
		: { sidebarWidth: SIDEBAR_WIDTH, sidebarVisible: true }
}

const writeText = (file: string, text: string | Buffer) =>
	writeFile(file, text, (error) => {
		if (error !== null) console.warn(`Could not write ${file}`, error)
	})

interface OpenTab {
	readonly view: WebContentsView
	/** What the tab was opened with: its URL until the first navigation commits. */
	readonly requested: string
	favicon: string | null
}

const urlOf = (open: OpenTab) => {
	const url = open.view.webContents.getURL()
	return url === "" ? open.requested : url
}

export class Browser extends Context.Service<Browser>()("bark/Browser", {
	make: Effect.gen(function* () {
		yield* Effect.promise(() => app.whenReady())

		const tabSession = session.fromPartition(PARTITION)
		tabSession.setUserAgent(chromeUserAgent(tabSession.getUserAgent()))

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

		const tabs = new Map<TabId, OpenTab>()
		/** Every tab's place, in the sidebar's order. */
		let order: Array<Placed> = []
		let activeTabId: TabId | null = null
		const savedLayout = readSavedLayout()
		let sidebarVisible = savedLayout.sidebarVisible
		let sidebarWidth = savedLayout.sidebarWidth
		let overlay: Overlay | null = null
		/** Set from an overlay's close until its view is off the page: the UI is animating it away. */
		let overlayExit: ReturnType<typeof setTimeout> | undefined
		let decisions = decodeDecisions(readText(sitePermissionsFile()))
		const savedPinned = decodePinnedExtensions(readText(pinnedExtensionsFile()))
		let pinned: ReadonlySet<string> = new Set(savedPinned._tag === "Some" ? savedPinned.value.pinned : [])
		/** The active tab's left edge: the sidebar's width or the inset, and in between while animating. */
		let tabLeft = sidebarVisible ? sidebarWidth : CONTENT_INSET
		let animation: ReturnType<typeof setInterval> | undefined
		/**
		 * The tab `extensions.addTab` is registering. The library activates every tab it is given and calls
		 * back `selectTab`, which would select background tabs; `openTab` decides that instead.
		 */
		let adding: TabId | null = null
		let savedSnapshot = ""

		const tabIdOf = (contents: Electron.WebContents) => TabId.make(String(contents.id))

		const tabOf = ({ id, zone }: Placed, open: OpenTab): Tab => {
			const contents = open.view.webContents
			return {
				id,
				url: urlOf(open),
				title: contents.getTitle(),
				zone,
				favicon: open.favicon,
				loading: contents.isLoading(),
				canGoBack: contents.navigationHistory.canGoBack(),
				canGoForward: contents.navigationHistory.canGoForward(),
			}
		}

		const siteOf = (contents: Electron.WebContents): Site => {
			const origin = originOf(contents.getURL())
			return {
				origin,
				permissions: permissionsFor(decisions, origin),
				muted: contents.isAudioMuted(),
				zoom: Math.round(contents.getZoomFactor() * 100),
			}
		}

		const activeSite = (): Site | null => {
			const open = activeTabId === null ? undefined : tabs.get(activeTabId)
			return open === undefined ? null : siteOf(open.view.webContents)
		}

		let themes = readSavedThemes()
		let themesTimer: ReturnType<typeof setTimeout> | undefined
		const appearance = (): Scheme => (nativeTheme.shouldUseDarkColors ? "Dark" : "Light")

		const state = (): BrowserState => ({
			tabs: order.flatMap((placed) => {
				const open = tabs.get(placed.id)
				return open === undefined ? [] : [tabOf(placed, open)]
			}),
			activeTabId,
			sidebarVisible,
			sidebarWidth,
			overlay,
			site: activeSite(),
			extensions: tabSession.extensions
				.getAllExtensions()
				.map(({ id, name, version }) => ({ id, name, version, pinned: pinned.has(id) })),
			partition: PARTITION,
			themes: allThemes(themes),
			themeId: activeTheme(themes).id,
			appearance: appearance(),
		})

		/** Writes the Favorites and Pinned tabs when they changed since the last write. */
		const save = () => {
			const kept = order.flatMap(({ id, zone }) => {
				const open = tabs.get(id)
				return zone === "Today" || open === undefined ? [] : [{ url: urlOf(open), zone }]
			})
			const snapshot = encodeSavedTabs(kept)
			if (snapshot === savedSnapshot) return
			savedSnapshot = snapshot
			writeText(savedTabsFile(), snapshot)
		}

		const saveLayout = () =>
			writeText(savedLayoutFile(), encodeSavedLayout({ sidebarWidth, sidebarVisible }))

		const publish = () => {
			const encoded = encodeState(state())
			for (const { webContents } of [ui, overlayView]) {
				if (!webContents.isDestroyed()) webContents.send(Channel.state, encoded)
			}
			save()
		}

		const placeOf = (id: TabId) => order.find((placed) => placed.id === id)
		const withZone = (placed: Placed, zone: TabZone): Placed => ({ ...placed, zone })

		const move = (id: TabId, zone: TabZone, index: number) => {
			order = moveTab(order, id, zone, index, withZone)
			publish()
		}

		/** Whether the overlay's view is over the page: while one is open, and while it animates away. */
		const overlayShown = () => overlay !== null || overlayExit !== undefined

		/** Over everything while shown; otherwise at the bottom, under the UI's view, still drawing. */
		const stackOverlay = () =>
			overlayShown()
				? window.contentView.addChildView(overlayView)
				: window.contentView.addChildView(overlayView, 0)

		const placeActiveTab = (width: number, height: number) => {
			const active = activeTabId === null ? undefined : tabs.get(activeTabId)
			active?.view.setBounds(tabBounds(width, height, tabLeft))
		}

		const layout = () => {
			const { width, height } = window.getContentBounds()
			ui.setBounds({ x: 0, y: 0, width, height })
			overlayView.setBounds({ x: 0, y: 0, width, height })
			placeActiveTab(width, height)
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
				const progress = Math.min(1, (performance.now() - start) / SIDEBAR_ANIMATION_MS)
				tabLeft = from + (target - from) * sidebarEasing(progress)
				// Only the tab moves: the UI's and the overlay's views keep their bounds.
				const { width, height } = window.getContentBounds()
				placeActiveTab(width, height)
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

		const select = (id: TabId) => {
			const next = tabs.get(id)
			if (next === undefined) return
			const previous = activeTabId === null ? undefined : tabs.get(activeTabId)
			if (previous !== undefined && previous !== next) window.contentView.removeChildView(previous.view)
			activeTabId = id
			window.contentView.addChildView(next.view)
			// A tab selected under the overlay (a link an extension opened, or the palette's pick while the
			// palette fades) stays under it.
			stackOverlay()
			layout()
			extensions.selectTab(next.view.webContents)
			if (overlay === null) next.view.webContents.focus()
			publish()
		}

		const active = () => (activeTabId === null ? undefined : tabs.get(activeTabId)?.view.webContents)

		/** Lays the overlay's view over the window and gives it the keyboard. */
		const openOverlay = (next: Overlay) => {
			// Opened while the last one animates away: the view stays, and the UI turns the exit around.
			clearTimeout(overlayExit)
			overlayExit = undefined
			overlay = next
			stackOverlay()
			layout()
			overlayView.webContents.focus()
			publish()
		}

		/** Lowers the overlay's view under the UI's once its exit is over; the page gets the pointer back. */
		const finishOverlayExit = () => {
			if (overlay !== null || overlayExit === undefined) return
			clearTimeout(overlayExit)
			overlayExit = undefined
			stackOverlay()
		}

		/**
		 * Closes the overlay. The page has the keyboard at once, and the overlay's view stays over it
		 * until the UI has animated the overlay away and says so, or the deadline passes.
		 */
		const closeOverlay = () => {
			if (overlay === null) return
			overlay = null
			overlayExit = setTimeout(finishOverlayExit, OVERLAY_EXIT_DEADLINE_MS)
			const focused = active() ?? ui.webContents
			focused.focus()
			publish()
		}

		/** Opens the palette; the same shortcut again closes it. */
		const openPalette = (mode: PaletteMode) =>
			overlay?._tag === "Palette" && overlay.mode === mode
				? closeOverlay()
				: openOverlay(Overlay.cases.Palette.make({ mode }))

		/** Opens the theme editor by the sidebar's foot, or closes it when it is open. */
		const toggleThemeEditor = () =>
			overlay?._tag === "ThemeEditor" ? closeOverlay() : openOverlay(Overlay.cases.ThemeEditor.make({}))

		const saveThemes = () => {
			clearTimeout(themesTimer)
			themesTimer = setTimeout(
				() => writeText(savedThemesFile(), encodeSavedThemes(themes)),
				THEME_SAVE_DELAY_MS,
			)
		}

		const changeThemes = (next: SavedThemes) => {
			themes = next
			saveThemes()
			publish()
		}

		/** An edited preset is saved as a copy under a new id. */
		const newThemeId = (): ThemeId => ThemeIdSchema.make(`custom-${Date.now().toString(36)}`)

		const notify = (message: string, detail: string) =>
			void dialog.showMessageBox(window, { type: "info", message, detail })

		/**
		 * Imports the themes of Arc's spaces from Arc's own files on this Mac. Without Arc here, the user can
		 * pick a `StorableSidebar.json` copied from another Mac. Importing again replaces those themes.
		 */
		const importArcThemes = async () => {
			const local = readText(arcSidebarFile())
			let found = local === undefined ? Option.none() : arcThemes(local)
			if (Option.isNone(found)) {
				const picked = await dialog.showOpenDialog(window, {
					title: "Import Themes from Arc",
					message:
						"Arc isn't installed here. Choose Arc's StorableSidebar.json, from ~/Library/Application Support/Arc on a Mac that has it.",
					buttonLabel: "Import",
					properties: ["openFile"],
					filters: [{ name: "Arc sidebar", extensions: ["json"] }],
				})
				const file = picked.filePaths[0]
				if (picked.canceled || file === undefined) return
				const text = readText(file)
				found = text === undefined ? Option.none() : arcThemes(text)
				if (Option.isNone(found)) {
					return notify(
						"That isn't Arc's sidebar file",
						"Choose StorableSidebar.json from ~/Library/Application Support/Arc.",
					)
				}
			}
			if (found.value.length === 0) {
				return notify("No themes to import", "None of your Arc spaces has a theme.")
			}
			if (overlay?._tag !== "ThemeEditor") openOverlay(Overlay.cases.ThemeEditor.make({}))
			changeThemes(addThemes(themes, found.value))
		}

		/** Opens the site controls under their button, when there is a site to control. */
		const openSiteControls = (anchor: Rect) =>
			overlay?._tag === "SiteControls" || active() === undefined
				? closeOverlay()
				: openOverlay(Overlay.cases.SiteControls.make({ anchor }))

		const close = (id: TabId) => {
			const open = tabs.get(id)
			if (open === undefined) return
			const index = order.findIndex((placed) => placed.id === id)
			order = order.filter((placed) => placed.id !== id)
			tabs.delete(id)
			window.contentView.removeChildView(open.view)
			extensions.removeTab(open.view.webContents)
			open.view.webContents.close()
			if (activeTabId === id) {
				activeTabId = null
				const neighbour = order[Math.min(index, order.length - 1)]
				if (neighbour !== undefined) select(neighbour.id)
				// With no tab left there is no site to control.
				else if (overlay?._tag === "SiteControls") closeOverlay()
			}
			publish()
		}

		const contextMenu = (contents: Electron.WebContents, params: Electron.ContextMenuParams) => {
			const items: Array<MenuItemConstructorOptions> = []
			if (params.linkURL !== "") {
				items.push(
					{ label: "Open Link in New Tab", click: () => openTab(params.linkURL, false, "Today") },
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
			const fromExtensions = extensions.getContextMenuItems(contents, params)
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

		const savePermissions = (next: typeof decisions) => {
			decisions = next
			writeText(sitePermissionsFile(), encodeDecisions(decisions))
			publish()
		}

		const setSitePermission = (permission: SitePermission, setting: PermissionSetting) => {
			const contents = active()
			const origin = contents === undefined ? null : originOf(contents.getURL())
			if (origin !== null) savePermissions(withSetting(decisions, origin, permission, setting))
		}

		const zoomSite = (direction: ZoomDirection) => {
			const contents = active()
			if (contents === undefined) return
			contents.setZoomFactor(zoomed(Math.round(contents.getZoomFactor() * 100), direction) / 100)
			publish()
		}

		const toggleSiteMuted = () => {
			const contents = active()
			if (contents === undefined) return
			contents.setAudioMuted(!contents.isAudioMuted())
			publish()
		}

		/** The macOS share sheet for the page's URL, where the button that asked for it was. */
		const shareSite = (x: number, y: number) => {
			const contents = active()
			if (contents === undefined) return
			closeOverlay()
			new ShareMenu({ urls: [contents.getURL()] }).popup({ window, x, y })
		}

		/** A picture of the page as it shows now: on the clipboard, and as a PNG in Downloads. */
		const captureSite = () => {
			const contents = active()
			if (contents === undefined) return
			void contents.capturePage().then((image) => {
				if (image.isEmpty()) return
				void clipboard.write([
					new ClipboardItem({
						"image/png": new Blob([new Uint8Array(image.toPNG())], { type: "image/png" }),
					}),
				])
				const taken = new Date().toLocaleString("sv-SE").replaceAll(":", ".").replace(" ", " at ")
				writeText(join(app.getPath("downloads"), `Bark Screenshot ${taken}.png`), image.toPNG())
			})
		}

		const toggleExtensionPinned = (id: string) => {
			pinned = new Set(pinned.has(id) ? [...pinned].filter((each) => each !== id) : [...pinned, id])
			writeText(pinnedExtensionsFile(), encodePinnedExtensions({ pinned: [...pinned] }))
			publish()
		}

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
					if (origin === null) return
					void tabSession.clearStorageData({ origin }).then(() => contents.reload())
				}),
				item(
					"Reset Permissions for This Site",
					decisions.some((each) => each.origin === origin),
					() => {
						if (origin !== null) savePermissions(withoutOrigin(decisions, origin))
					},
				),
				{ type: "separator" },
				item("Actual Size", Math.round(contents.getZoomFactor() * 100) !== 100, () =>
					zoomSite("Reset"),
				),
				item("Reload Without Cache", true, () => contents.reloadIgnoringCache()),
				{ type: "separator" },
				item("View Page Source", origin !== null, () => {
					openTab(`view-source:${url}`, true, "Today")
				}),
			]).popup({ window, x, y })
		}

		/** The tab's own menu, from a right click in the sidebar: where it lives, and the usual actions. */
		const tabMenu = (id: TabId) => {
			const placed = placeOf(id)
			const open = tabs.get(id)
			if (placed === undefined || open === undefined) return
			const toggle = (zone: TabZone) => move(id, placed.zone === zone ? "Today" : zone, Infinity)
			Menu.buildFromTemplate([
				{
					label: placed.zone === "Favorite" ? "Remove from Favorites" : "Add to Favorites",
					click: () => toggle("Favorite"),
				},
				{
					label: placed.zone === "Pinned" ? "Unpin Tab" : "Pin Tab",
					click: () => toggle("Pinned"),
				},
				{ type: "separator" },
				{ label: "Copy Link", click: () => clipboard.writeText(open.view.webContents.getURL()) },
				{ label: "Duplicate", click: () => openTab(open.view.webContents.getURL(), true, "Today") },
				{ type: "separator" },
				{ label: "Close Tab", click: () => close(id) },
			]).popup({ window })
		}

		/**
		 * Opens a tab in `zone`: a new Today tab goes to the top of Today, as in Arc, and a restored
		 * Favorite or Pinned tab to the end of its zone.
		 */
		const openTab = (url: string, activate: boolean, zone: TabZone): WebContentsView => {
			const view = new WebContentsView({
				webPreferences: { session: tabSession, sandbox: true, contextIsolation: true },
			})
			view.setBorderRadius(10)
			const contents = view.webContents
			const id = tabIdOf(contents)
			const open: OpenTab = { view, requested: url, favicon: null }
			tabs.set(id, open)
			order = moveTab([...order, { id, zone }], id, zone, zone === "Today" ? 0 : Infinity, withZone)
			adding = id
			extensions.addTab(contents, window)
			adding = null

			contents.on("did-start-loading", publish)
			contents.on("did-stop-loading", publish)
			contents.on("page-title-updated", publish)
			contents.on("did-navigate", publish)
			contents.on("did-navigate-in-page", publish)
			contents.on("page-favicon-updated", (_event, favicons) => {
				open.favicon = favicons[0] ?? null
				publish()
			})
			contents.setWindowOpenHandler(({ url: target, disposition }) => {
				// A popup with window features (OAuth sign-in, a payment sheet) stays a real window, so
				// `window.opener` keeps working; links that open a tab become one.
				if (disposition === "new-window") return { action: "allow" }
				openTab(target, disposition !== "background-tab", "Today")
				return { action: "deny" }
			})
			contents.on("context-menu", (_event, params) => contextMenu(contents, params))
			contents.on("destroyed", () => {
				if (tabs.has(id)) close(id)
			})

			void contents.loadURL(url)
			if (activate || activeTabId === null) select(id)
			else {
				// Tell the extensions which tab is still active, since `addTab` told them otherwise.
				const current = activeTabId === null ? undefined : tabs.get(activeTabId)
				if (current !== undefined) extensions.selectTab(current.view.webContents)
				publish()
			}
			return view
		}

		const run = (command: ShellCommand) =>
			ShellCommand.match(command, {
				OpenTab: ({ input }) => {
					openTab(resolveInput(input), true, "Today")
				},
				SelectTab: ({ id }) => select(id),
				CloseTab: ({ id }) => close(id),
				NavigateTab: ({ id, input }) => {
					const open = tabs.get(id)
					if (open === undefined) return
					void open.view.webContents.loadURL(resolveInput(input))
					open.view.webContents.focus()
				},
				MoveTab: ({ id, zone, index }) => move(id, zone, index),
				RunAction: ({ id }) => runAction(id),
				OpenPalette: ({ mode }) => openPalette(mode),
				OpenSiteControls: ({ anchor }) => openSiteControls(anchor),
				CloseOverlay: closeOverlay,
				FinishedOverlayExit: finishOverlayExit,
				ShareSite: ({ x, y }) => shareSite(x, y),
				CaptureSite: captureSite,
				SetSitePermission: ({ permission, setting }) => setSitePermission(permission, setting),
				ToggleSiteMuted: toggleSiteMuted,
				ZoomSite: ({ direction }) => zoomSite(direction),
				ToggleExtensionPinned: ({ id }) => toggleExtensionPinned(id),
				BeginSidebarResize: beginResize,
				ResizeSidebar: ({ width }) => resize(width),
				EndSidebarResize: endResize,
				ShowTabMenu: ({ id }) => tabMenu(id),
				ShowSiteMenu: ({ x, y }) => siteMenu(x, y),
				SelectTheme: ({ id }) => changeThemes(selectTheme(themes, id)),
				EditTheme: ({ backdrop }) =>
					changeThemes(editActiveTheme(themes, appearance(), backdrop, newThemeId())),
				SetThemeMode: ({ mode }) =>
					changeThemes(setActiveThemeMode(themes, appearance(), mode, newThemeId())),
				DeleteTheme: ({ id }) => changeThemes(deleteTheme(themes, id)),
			})

		const extensions = new ElectronChromeExtensions({
			session: tabSession,
			createTab: (details) => {
				const view = openTab(details.url ?? "about:blank", details.active !== false, "Today")
				return Promise.resolve([view.webContents, window])
			},
			selectTab: (contents) => {
				const id = tabIdOf(contents)
				if (id !== adding) select(id)
			},
			removeTab: (contents) => close(tabIdOf(contents)),
			// One window for now: an extension's new window opens as a tab in it.
			createWindow: (details) => {
				const urls = details.url === undefined ? [] : [details.url].flat()
				for (const url of urls) openTab(url, true, "Today")
				return Promise.resolve(window)
			},
		})
		// The UI shows the extensions' buttons; their icons load over `crx://` in the UI's own session.
		ElectronChromeExtensions.handleCRXProtocol(session.defaultSession)
		tabSession.extensions.on("extension-loaded", publish)
		tabSession.extensions.on("extension-unloaded", publish)
		// An adaptive theme follows the system's light and dark mode.
		nativeTheme.on("updated", publish)

		/**
		 * The site controls decide these four per site. Everything is granted unless the site was blocked,
		 * which is what Electron does with no handler: there is no prompt to ask the user with yet.
		 */
		tabSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
			const mediaTypes = "mediaTypes" in details ? (details.mediaTypes ?? []) : []
			const asked = permissionsAsked(permission, mediaTypes)
			callback(permits(decisions, originOf(details.requestingUrl), asked))
		})
		tabSession.setPermissionCheckHandler((_contents, permission, requestingOrigin, { mediaType }) =>
			permits(
				decisions,
				originOf(requestingOrigin),
				permissionsAsked(permission, mediaType === undefined ? [] : [mediaType]),
			),
		)

		yield* Effect.promise(() => installChromeWebStore({ session: tabSession }))
		for (const id of PREINSTALL) {
			if (tabSession.extensions.getExtension(id) !== null) continue
			yield* Effect.tryPromise(() => installExtension(id, { session: tabSession })).pipe(
				Effect.catch((error) => Effect.logWarning(`Could not install extension ${id}`, error)),
			)
		}

		// A profile from before extensions could be pinned keeps them all in the address bar, as they were.
		if (savedPinned._tag === "None") {
			pinned = new Set(tabSession.extensions.getAllExtensions().map(({ id }) => id))
			writeText(pinnedExtensionsFile(), encodePinnedExtensions({ pinned: [...pinned] }))
		}

		const fromUi = (sender: Electron.WebContents) =>
			sender === ui.webContents || sender === overlayView.webContents
		ipcMain.on(Channel.ready, (event) => {
			if (fromUi(event.sender)) publish()
		})
		ipcMain.on(Channel.command, (event, raw: unknown) => {
			if (!fromUi(event.sender)) return
			const command = decodeCommand(raw)
			if (command._tag === "None") return
			// Whatever the palette asks for is its last word: it closes, and the page has the keyboard again.
			// The site controls stay open while their rows are toggled, and say when to close.
			// The site controls saying they are gone, while the palette opened over them, is not the palette's.
			const fromPalette = event.sender === overlayView.webContents && overlay?._tag === "Palette"
			if (fromPalette && command.value._tag !== "FinishedOverlayExit") closeOverlay()
			run(command.value)
		})

		if (process.platform === "darwin") window.setWindowButtonVisibility(sidebarVisible)
		window.on("resize", layout)
		window.on("closed", () => app.quit())
		layout()
		if (UI_URL !== undefined) {
			void ui.webContents.loadURL(UI_URL)
			void overlayView.webContents.loadURL(`${UI_URL}?${new URLSearchParams(OVERLAY_QUERY).toString()}`)
		} else {
			void ui.webContents.loadFile(UI_FILE)
			void overlayView.webContents.loadFile(UI_FILE, { query: OVERLAY_QUERY })
		}
		ui.webContents.once("did-finish-load", () => window.show())

		const saved = readSavedTabs()
		for (const { url, zone } of saved) openTab(url, false, zone)
		savedSnapshot = encodeSavedTabs(saved)
		if (saved.length === 0) openTab(START_URL, true, "Today")

		const cycle = (step: number) => {
			if (activeTabId === null || order.length === 0) return
			const at = order.findIndex((placed) => placed.id === activeTabId)
			const next = order[(at + step + order.length) % order.length]
			if (next !== undefined) select(next.id)
		}

		/** Sends the active tab to `zone`, or back to Today when it is already there. */
		const toggleActiveZone = (zone: TabZone) => {
			const placed = activeTabId === null ? undefined : placeOf(activeTabId)
			if (placed !== undefined) move(placed.id, placed.zone === zone ? "Today" : zone, Infinity)
		}

		/** The theme editor sits by the sidebar, so either brings the sidebar back if it is hidden. */
		const runThemeAction = (id: "EditTheme" | "ImportArcThemes") => {
			const opening = id === "ImportArcThemes" || overlay?._tag !== "ThemeEditor"
			if (opening && !sidebarVisible) toggleSidebar()
			Match.value(id).pipe(
				Match.when("EditTheme", toggleThemeEditor),
				Match.when("ImportArcThemes", () => void importArcThemes()),
				Match.exhaustive,
			)
		}

		/** Runs one of the browser's actions, from the app menu, the sidebar or the palette. */
		const runAction = (id: ActionId): void => {
			if (!actionAvailable(id, state())) return
			// Any action but the two that open the palette ends it, as picking the action in it would. The
			// site controls stay, showing what the action did to the site.
			if (id !== "NewTab" && id !== "OpenLocation" && overlay?._tag === "Palette") closeOverlay()
			const tab = active()
			Match.value(id).pipe(
				Match.when("NewTab", () => openPalette("NewTab")),
				Match.when("OpenLocation", () => openPalette("CurrentTab")),
				Match.when("CloseTab", () => {
					if (activeTabId !== null) close(activeTabId)
				}),
				Match.when("DuplicateTab", () => {
					if (tab !== undefined) openTab(tab.getURL(), true, "Today")
				}),
				Match.when("CopyUrl", () => {
					if (tab !== undefined) clipboard.writeText(tab.getURL())
				}),
				Match.when("Reload", () => tab?.reload()),
				Match.when("GoBack", () => tab?.navigationHistory.goBack()),
				Match.when("GoForward", () => tab?.navigationHistory.goForward()),
				Match.when("NextTab", () => cycle(1)),
				Match.when("PreviousTab", () => cycle(-1)),
				// Cmd+D: pins a Today tab, and sends a Pinned one back to Today.
				Match.when("TogglePin", () => toggleActiveZone("Pinned")),
				Match.when("ToggleFavorite", () => toggleActiveZone("Favorite")),
				Match.when("ClearToday", () => {
					for (const { id: today } of order.filter((placed) => placed.zone === "Today"))
						close(today)
				}),
				Match.when("ToggleSidebar", toggleSidebar),
				Match.when("ResetSidebarWidth", () => {
					resize(SIDEBAR_WIDTH)
					saveLayout()
				}),
				Match.whenOr("EditTheme", "ImportArcThemes", runThemeAction),
				Match.when("ToggleFullScreen", () => window.setFullScreen(!window.isFullScreen())),
				Match.when("OpenDevTools", () => tab?.openDevTools()),
				Match.when("OpenUiDevTools", () => ui.webContents.openDevTools({ mode: "detach" })),
				Match.exhaustive,
			)
		}

		return { runAction }
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
