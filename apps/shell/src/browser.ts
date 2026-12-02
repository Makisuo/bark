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
	BrowserState as BrowserStateSchema,
	type UiRequest,
} from "@bark/protocol"
import { Context, Effect, Layer, Schema } from "effect"
import {
	app,
	BaseWindow,
	ipcMain,
	Menu,
	MenuItem,
	type MenuItemConstructorOptions,
	session,
	WebContentsView,
} from "electron"
import { ElectronChromeExtensions } from "electron-chrome-extensions"
import { installChromeWebStore, installExtension } from "electron-chrome-web-store"
import { join } from "node:path"
import { tabBounds } from "./layout.ts"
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

interface OpenTab {
	readonly view: WebContentsView
	favicon: string | null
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
		const order: Array<TabId> = []
		let activeTabId: TabId | null = null

		const tabIdOf = (contents: Electron.WebContents) => TabId.make(String(contents.id))

		const tabOf = (id: TabId, open: OpenTab): Tab => {
			const contents = open.view.webContents
			return {
				id,
				url: contents.getURL(),
				title: contents.getTitle(),
				favicon: open.favicon,
				loading: contents.isLoading(),
				canGoBack: contents.navigationHistory.canGoBack(),
				canGoForward: contents.navigationHistory.canGoForward(),
			}
		}

		const state = (): BrowserState => ({
			tabs: order.flatMap((id) => {
				const open = tabs.get(id)
				return open === undefined ? [] : [tabOf(id, open)]
			}),
			activeTabId,
			extensions: tabSession.extensions
				.getAllExtensions()
				.map(({ id, name, version }) => ({ id, name, version })),
			partition: PARTITION,
		})

		const publish = () => {
			if (!ui.webContents.isDestroyed()) ui.webContents.send(Channel.state, encodeState(state()))
		}

		const askUi = (request: UiRequest) => {
			ui.webContents.focus()
			ui.webContents.send(Channel.uiRequest, request)
		}

		const layout = () => {
			const { width, height } = window.getContentBounds()
			ui.setBounds({ x: 0, y: 0, width, height })
			const active = activeTabId === null ? undefined : tabs.get(activeTabId)
			active?.view.setBounds(tabBounds(width, height))
		}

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
			const index = order.indexOf(id)
			order.splice(index, 1)
			tabs.delete(id)
			window.contentView.removeChildView(open.view)
			extensions.removeTab(open.view.webContents)
			open.view.webContents.close()
			if (activeTabId === id) {
				activeTabId = null
				const neighbour = order[Math.min(index, order.length - 1)]
				if (neighbour !== undefined) select(neighbour)
			}
			publish()
		}

		const contextMenu = (contents: Electron.WebContents, params: Electron.ContextMenuParams) => {
			const items: Array<MenuItemConstructorOptions> = []
			if (params.linkURL !== "") {
				items.push(
					{ label: "Open Link in New Tab", click: () => openTab(params.linkURL, false) },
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

		const openTab = (url: string, activate: boolean): WebContentsView => {
			const view = new WebContentsView({
				webPreferences: { session: tabSession, sandbox: true, contextIsolation: true },
			})
			view.setBorderRadius(10)
			const contents = view.webContents
			const id = tabIdOf(contents)
			const open: OpenTab = { view, favicon: null }
			tabs.set(id, open)
			const after = activeTabId === null ? -1 : order.indexOf(activeTabId)
			order.splice(after + 1, 0, id)
			extensions.addTab(contents, window)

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
				openTab(target, disposition !== "background-tab")
				return { action: "deny" }
			})
			contents.on("context-menu", (_event, params) => contextMenu(contents, params))
			contents.on("destroyed", () => {
				if (tabs.has(id)) close(id)
			})

			void contents.loadURL(url)
			if (activate || activeTabId === null) select(id)
			else publish()
			return view
		}

		const run = (command: ShellCommand) =>
			ShellCommand.match(command, {
				OpenTab: ({ input }) => {
					openTab(resolveInput(input), true)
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
			})

		const extensions = new ElectronChromeExtensions({
			session: tabSession,
			createTab: (details) => {
				const view = openTab(details.url ?? "about:blank", details.active !== false)
				return Promise.resolve([view.webContents, window])
			},
			selectTab: (contents) => select(tabIdOf(contents)),
			removeTab: (contents) => close(tabIdOf(contents)),
			// One window for now: an extension's new window opens as a tab in it.
			createWindow: (details) => {
				const urls = details.url === undefined ? [] : [details.url].flat()
				for (const url of urls) openTab(url, true)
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

		window.on("resize", layout)
		window.on("closed", () => app.quit())
		layout()
		if (UI_URL !== undefined) void ui.webContents.loadURL(UI_URL)
		else void ui.webContents.loadFile(UI_FILE)
		ui.webContents.once("did-finish-load", () => window.show())

		openTab(START_URL, true)

		const active = () => (activeTabId === null ? undefined : tabs.get(activeTabId)?.view.webContents)
		const cycle = (step: number) => {
			if (activeTabId === null || order.length === 0) return
			const next = order[(order.indexOf(activeTabId) + step + order.length) % order.length]
			if (next !== undefined) select(next)
		}

		return {
			askUi,
			active,
			closeActive: () => {
				if (activeTabId !== null) close(activeTabId)
			},
			nextTab: () => cycle(1),
			previousTab: () => cycle(-1),
			openUiDevTools: () => ui.webContents.openDevTools({ mode: "detach" }),
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
