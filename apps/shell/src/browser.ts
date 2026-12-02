/**
 * The browser: one window holding the UI's view (full size, under everything) and the active tab's view
 * (right of the sidebar). Tabs live in one persistent session, where Chrome extensions and the Chrome
 * Web Store are installed. The UI gets the whole `BrowserState` on every change and sends back
 * `ShellCommand`s.
 */
import {
	type BrowserState,
	Channel,
	resolveInput,
	ShellCommand,
	type Tab,
	TabId,
	TabZone,
	BrowserState as BrowserStateSchema,
	CONTENT_INSET,
	clampSidebarWidth,
	SIDEBAR_ANIMATION_MS,
	SIDEBAR_WIDTH,
	type UiRequest,
} from "@bark/protocol"
import { Context, Effect, Layer, Schema } from "effect"
import {
	app,
	BaseWindow,
	clipboard,
	ipcMain,
	Menu,
	MenuItem,
	type MenuItemConstructorOptions,
	session,
	WebContentsView,
} from "electron"
import { ElectronChromeExtensions } from "electron-chrome-extensions"
import { installChromeWebStore, installExtension } from "electron-chrome-web-store"
import { readFileSync, writeFile } from "node:fs"
import { join } from "node:path"
import { sidebarEasing, tabBounds } from "./layout.ts"
import { moveTab, type Placed } from "./tabs.ts"
import { chromeUserAgent } from "./user-agent.ts"

const PARTITION = "persist:bark"
const START_URL = "https://www.google.com"
const UI_URL = process.env.BARK_UI_URL
const UI_FILE = join(import.meta.dirname, "../../ui/dist/index.html")
const PRELOAD = join(import.meta.dirname, "preload.cjs")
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

/** BOUNDARY: the file is whatever is on disk; a missing one reads as `undefined`. */
const readText = (file: string): string | undefined => {
	try {
		return readFileSync(file, "utf8")
	} catch {
		return undefined
	}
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

const writeText = (file: string, text: string) =>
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

		const tabs = new Map<TabId, OpenTab>()
		/** Every tab's place, in the sidebar's order. */
		let order: Array<Placed> = []
		let activeTabId: TabId | null = null
		const savedLayout = readSavedLayout()
		let sidebarVisible = savedLayout.sidebarVisible
		let sidebarWidth = savedLayout.sidebarWidth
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

		const state = (): BrowserState => ({
			tabs: order.flatMap((placed) => {
				const open = tabs.get(placed.id)
				return open === undefined ? [] : [tabOf(placed, open)]
			}),
			activeTabId,
			sidebarVisible,
			sidebarWidth,
			extensions: tabSession.extensions
				.getAllExtensions()
				.map(({ id, name, version }) => ({ id, name, version })),
			partition: PARTITION,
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
			if (!ui.webContents.isDestroyed()) ui.webContents.send(Channel.state, encodeState(state()))
			save()
		}

		const placeOf = (id: TabId) => order.find((placed) => placed.id === id)
		const withZone = (placed: Placed, zone: TabZone): Placed => ({ ...placed, zone })

		const move = (id: TabId, zone: TabZone, index: number) => {
			order = moveTab(order, id, zone, index, withZone)
			publish()
		}

		const askUi = (request: UiRequest) => {
			ui.webContents.focus()
			ui.webContents.send(Channel.uiRequest, request)
		}

		const layout = () => {
			const { width, height } = window.getContentBounds()
			ui.setBounds({ x: 0, y: 0, width, height })
			const active = activeTabId === null ? undefined : tabs.get(activeTabId)
			active?.view.setBounds(tabBounds(width, height, tabLeft))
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
				layout()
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
			layout()
			extensions.selectTab(next.view.webContents)
			next.view.webContents.focus()
			publish()
		}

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
				GoBack: ({ id }) => tabs.get(id)?.view.webContents.navigationHistory.goBack(),
				GoForward: ({ id }) => tabs.get(id)?.view.webContents.navigationHistory.goForward(),
				Reload: ({ id }) => tabs.get(id)?.view.webContents.reload(),
				MoveTab: ({ id, zone, index }) => move(id, zone, index),
				ClearToday: () => {
					for (const { id } of order.filter((placed) => placed.zone === "Today")) close(id)
				},
				ToggleSidebar: toggleSidebar,
				BeginSidebarResize: beginResize,
				ResizeSidebar: ({ width }) => resize(width),
				EndSidebarResize: endResize,
				ShowTabMenu: ({ id }) => tabMenu(id),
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

		yield* Effect.promise(() => installChromeWebStore({ session: tabSession }))
		for (const id of PREINSTALL) {
			if (tabSession.extensions.getExtension(id) !== null) continue
			yield* Effect.tryPromise(() => installExtension(id, { session: tabSession })).pipe(
				Effect.catch((error) => Effect.logWarning(`Could not install extension ${id}`, error)),
			)
		}

		ipcMain.on(Channel.ready, (event) => {
			if (event.sender === ui.webContents) publish()
		})
		ipcMain.on(Channel.command, (event, raw: unknown) => {
			if (event.sender !== ui.webContents) return
			const command = decodeCommand(raw)
			if (command._tag === "Some") run(command.value)
		})

		if (process.platform === "darwin") window.setWindowButtonVisibility(sidebarVisible)
		window.on("resize", layout)
		window.on("closed", () => app.quit())
		layout()
		if (UI_URL !== undefined) void ui.webContents.loadURL(UI_URL)
		else void ui.webContents.loadFile(UI_FILE)
		ui.webContents.once("did-finish-load", () => window.show())

		const saved = readSavedTabs()
		for (const { url, zone } of saved) openTab(url, false, zone)
		savedSnapshot = encodeSavedTabs(saved)
		if (saved.length === 0) openTab(START_URL, true, "Today")

		const active = () => (activeTabId === null ? undefined : tabs.get(activeTabId)?.view.webContents)
		const cycle = (step: number) => {
			if (activeTabId === null || order.length === 0) return
			const at = order.findIndex((placed) => placed.id === activeTabId)
			const next = order[(at + step + order.length) % order.length]
			if (next !== undefined) select(next.id)
		}

		return {
			askUi,
			active,
			closeActive: () => {
				if (activeTabId !== null) close(activeTabId)
			},
			nextTab: () => cycle(1),
			toggleSidebar,
			/** Cmd+D: pins a Today tab, and sends a Pinned or Favorite one back to Today. */
			togglePinActive: () => {
				const placed = activeTabId === null ? undefined : placeOf(activeTabId)
				if (placed !== undefined)
					move(placed.id, placed.zone === "Today" ? "Pinned" : "Today", Infinity)
			},
			copyActiveUrl: () => {
				const url = active()?.getURL()
				if (url !== undefined) clipboard.writeText(url)
			},
			previousTab: () => cycle(-1),
			openUiDevTools: () => ui.webContents.openDevTools({ mode: "detach" }),
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
