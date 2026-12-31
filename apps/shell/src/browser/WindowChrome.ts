/**
 * Main window chrome and shared UI surfaces: the main `HostWindow`, UI and overlay `UiView`s,
 * profile resource bridges (icons and snapshots), toasts, overlays, menus, window visibility/focus,
 * and hook points for higher-tier domains (focus restoration, layout, overlay cleanup).
 */
import { type Session, UiHost, WindowHost, type WindowShortcut } from "@bark/engine"
import { Desktop } from "@bark/engine/desktop"
import {
	actionSupported,
	boundShortcuts,
	Overlay,
	type PaletteMode,
	settingsPageOf,
	type TabId,
	type ThemeColor,
} from "@bark/protocol"
import { Context, Deferred, Effect, Layer, Match } from "effect"
import { join } from "node:path"
import { ICON_SCHEME, makeIcons } from "../favicons.ts"
import { makeSnapshots, SNAPSHOT_DIR, SNAPSHOT_SCHEME } from "../snapshots.ts"
import { Storage } from "../storage.ts"
import { makeTimer } from "../timers.ts"
import { makeDesktopIntegration } from "./desktop-integration.ts"
import { BrowserPrefs } from "./BrowserPrefs.ts"
import { BrowserRuntime } from "./BrowserRuntime.ts"
import { makeMenus } from "./menus.ts"
import { makeOverlay, type OverlayEnds, type OverlayFits } from "./overlay.ts"
import { makeToast } from "./toast.ts"

interface OverlayChromeHooks {
	readonly find?: () => void
	readonly peek?: () => void
	readonly suggestions?: () => void
	readonly switcher?: () => void
	readonly recording?: () => void
	readonly focusPage?: () => void
	readonly giveBackKeyboard?: () => void
	readonly idleFits?: () => OverlayFits
	readonly exited?: () => void
	readonly syncPrompt?: () => void
	readonly layout?: () => void
}

interface MutableChromeHooks {
	find: () => void
	peek: () => void
	suggestions: () => void
	switcher: () => void
	recording: () => void
	focusPage: () => void
	giveBackKeyboard: () => void
	idleFits: () => OverlayFits
	readonly exited: Array<() => void>
	syncPrompt: () => void
	layout: () => void
}

export class WindowChrome extends Context.Service<WindowChrome>()("bark/browser/WindowChrome", {
	make: Effect.gen(function* () {
		const runtime = yield* BrowserRuntime
		const browserPrefs = yield* BrowserPrefs
		const windowHost = yield* WindowHost
		const uiHost = yield* UiHost
		const desktop = yield* Desktop
		const storage = yield* Storage

		const { cell, publish, tearingDown, showIn, unsupported } = runtime
		const { prefs, introduces, resolve, savedBindings } = browserPrefs

		// Initial shortcuts sent with the window creation command; `CommandDispatcher` replaces these
		// with live handlers once all services are constructed (`shortcuts.mainKeys()`).
		const initialShortcuts = new Map<string, WindowShortcut>()
		const noop = () => {}
		for (let n = 1; n <= 9; n++) {
			initialShortcuts.set("⌘" + n, { priority: "Always", toPage: noop, run: noop })
			initialShortcuts.set("⌃" + n, { priority: "Always", toPage: noop, run: noop })
		}
		initialShortcuts.set("⌃⌥⌘N", { priority: "PreferBark", toPage: noop, run: noop })
		for (const { id, keys: key, priority } of boundShortcuts(savedBindings)) {
			if (!actionSupported(id, { unsupported }) || id === "CloseSplitPane") continue
			initialShortcuts.set(key, { priority, toPage: noop, run: noop })
		}

		const window = windowHost.createWindow({
			role: "main",
			shortcuts: initialShortcuts,
			size: { width: 1440, height: 900 },
			minimumSize: { width: 720, height: 480 },
			buttons: { x: 18, y: 18 },
			translucent: prefs().windowOpacity < 1,
			drawsButtons: true,
		})
		runtime.bindMainWindow(window)

		const ui = uiHost.createUiView("main")
		window.addView(ui)

		/**
		 * The command palette and the site controls float over the page, which the UI's view cannot: it
		 * sits under the tab, and raised above it its background would cover the page. So they share a
		 * transparent view of their own, loaded once and laid over everything only while one is open.
		 */
		const overlayView = uiHost.createUiView("overlay")
		window.addView(overlayView, 0)

		/** The icons that are `data:` URLs, which the UI loads from the shell instead (`favicons.ts`). */
		const icons = makeIcons<Session>()
		uiHost.serveUi(ICON_SCHEME, (request) => {
			const source = icons.source(request.url)
			if (source === undefined) return Effect.succeed(new Response(null, { status: 404 }))
			const { src, owner } = source
			// A web icon is fetched in its tab's session, with its cookies, so a site behind a sign-in gives it.
			const fetched =
				owner === undefined ? Effect.promise(() => fetch(src)) : owner.fetch(src).pipe(Effect.orDie)
			return fetched.pipe(
				Effect.map((response) =>
					response.ok
						? new Response(response.body, {
								headers: {
									"content-type": response.headers.get("content-type") ?? "",
									"cache-control": "private, max-age=86400",
								},
							})
						: new Response(null, { status: 404 }),
				),
				Effect.catchDefect(() => Effect.succeed(new Response(null, { status: 502 }))),
			)
		})

		/** The URL the UI shows an icon with; a web one is fetched in `session`, the profile's it belongs to. */
		const iconUrl = (src: string | null, session: Session) =>
			src === null ? null : icons.url(src, { key: session.profile, value: session })

		/** Each extension's button picture as a `data:` URL, by its id and version, or null for none. */
		const MAX_EXTENSION_PICTURES = 256
		const extensionPictures = new Map<string, string | null>()
		/** The URL the UI shows an extension's button with, from the PNG its manifest names. */
		const extensionIcon = (extensions: Session["extensions"], id: string, version: string) => {
			const key = `${id}@${version}`
			let picture = extensionPictures.get(key)
			if (picture === undefined) {
				const png = extensions.icon(id, 32)
				picture =
					png === undefined ? null : `data:image/png;base64,${Buffer.from(png).toString("base64")}`
				if (extensionPictures.size >= MAX_EXTENSION_PICTURES) {
					const oldest = extensionPictures.keys().next().value
					if (oldest !== undefined) extensionPictures.delete(oldest)
				}
				extensionPictures.set(key, picture)
			}
			return picture === null ? undefined : icons.url(picture)
		}

		/** What the extension drew its button as over the tab on screen, its picture as the UI's URL for it. */
		const extensionFace = (extensions: Session["extensions"], id: string) => {
			const face = extensions.buttonFace(id)
			return face?.icon === undefined ? face : { ...face, icon: icons.url(face.icon) }
		}

		/** What each tab last looked like, which it shows while it wakes (`snapshots.ts`). */
		const snapshots = makeSnapshots()
		uiHost.serveUi(SNAPSHOT_SCHEME, (request) => {
			const file = snapshots.file(request.url)
			return file === undefined
				? Effect.succeed(new Response(null, { status: 404 }))
				: storage.readBytes(join(file.dir, SNAPSHOT_DIR, file.name)).pipe(
						Effect.map((bytes) =>
							bytes === undefined
								? new Response(null, { status: 404 })
								: new Response(new Uint8Array(bytes), {
										headers: {
											"content-type": "image/jpeg",
											"cache-control": "no-store",
										},
									}),
						),
					)
		})

		/** By icon, its main colour (`favicon-tint.ts`), or `undefined` while it is still being worked out. */
		const tints = new Map<string, ThemeColor | null | undefined>()

		// Higher-tier services register their cleanup/focus/layout hooks once mounted.
		const hooks: MutableChromeHooks = {
			find: () => {},
			peek: () => {},
			suggestions: () => {},
			switcher: () => {},
			recording: () => {},
			focusPage: () => ui.page.focus(),
			giveBackKeyboard: () => ui.page.focus(),
			idleFits: () => (toasts.current() !== null ? "Toast" : "Window"),
			exited: [],
			syncPrompt: () => {},
			layout: () => {},
		}

		const layout = () => hooks.layout()

		/** The toast (`browser/toast.ts`). */
		const toasts = makeToast({
			cell,
			timer: yield* makeTimer,
			overlayOpen: () => overlays.current() !== null,
			fitted: () => overlays.fits() === "Toast",
			fit: () => overlays.fitIdle(),
			layout,
		})

		const ends: OverlayEnds = {
			find: () => hooks.find(),
			peek: () => hooks.peek(),
			suggestions: () => hooks.suggestions(),
			switcher: () => hooks.switcher(),
			recording: () => hooks.recording(),
			menu: () => menus.drop(),
			toast: () => toasts.drop(),
		}

		/** The overlay and its view (`browser/overlay.ts`). */
		const overlays = makeOverlay({
			cell,
			deadline: yield* makeTimer,
			initial: introduces ? Overlay.cases.Intro.make({ onboarding: true }) : null,
			ends,
			focus: () => overlayView.page.focus(),
			focusPage: () => hooks.focusPage(),
			giveBackKeyboard: () => hooks.giveBackKeyboard(),
			idleFits: () => hooks.idleFits(),
			toastExiting: toasts.exiting,
			exited: () => {
				for (const fn of hooks.exited) fn()
			},
			syncPrompt: () => hooks.syncPrompt(),
			layout,
			publish,
			tearingDown,
		})

		/** The browser's own menus (`browser/menus.ts`). */
		const menus = makeMenus({
			cell,
			overlay: overlays.current,
			overlayKeyboard: overlays.keyboard,
			openOverlay: (next) => overlays.open(next),
			closeOverlay: overlays.close,
			focus: () => overlayView.page.focus(),
			giveBackKeyboard: () => hooks.giveBackKeyboard(),
			viewport: () => {
				const { width, height } = window.contentSize()
				return { width, height }
			},
			drawsMenus: () => desktop.drawsMenus === true,
			popup: (items) => desktop.popup(items, window),
		})

		/** Shows a window still waiting for the intro's cover (`INTRO_START_DEADLINE_MS`). */
		const introDeadline = yield* makeTimer

		/** Whether the window was shown, which happens once: when the UI has loaded, or the intro is up. */
		let windowShown = false
		const shown = yield* Deferred.make<void>()
		const showWindow = () => {
			if (windowShown) return
			windowShown = true
			showIn(window)
			Deferred.doneUnsafe(shown, Effect.void)
		}

		/** The intro's cover is up: a window that waited for it shows, and a key pressed now skips it. */
		const startedIntro = () => {
			showWindow()
			if (Overlay.guards.Intro(overlays.current())) overlayView.page.focus()
		}

		/** Opens the palette; the same shortcut again closes it. */
		const openPalette = (mode: PaletteMode) =>
			Match.value(overlays.current()).pipe(
				Match.when({ _tag: "Palette", mode }, overlays.close),
				Match.orElse(() => overlays.open(Overlay.cases.Palette.make({ mode }))),
			)

		/**
		 * Opens Settings for an address of the browser's own pages (`bark://extensions`,
		 * `chrome://settings`), which no tab can load; whether it was one.
		 */
		const openedSettingsPage = (input: string) => {
			const page = settingsPageOf(resolve(input))
			if (page === null) return false
			overlays.open(Overlay.cases.Settings.make({ section: page.section }))
			return true
		}

		/** The preview's card takes the keyboard, once the pointer is on it or its field is pressed. */
		const takeOverlayKeyboard = () => {
			if (Overlay.guards.FolderPreview(overlays.current())) overlays.takeKeyboard()
		}

		const notify = (message: string, detail: string) =>
			desktop.ask(window, { kind: "Info", message, detail })

		/** The tab whose page is in its own full screen (a video's full screen button), filling the window. */
		let fullScreenTab: TabId | null = null
		/** Whether the window went full screen for that page, rather than already being so. */
		let fullScreenForPage = false
		/** Whether the window is key, as its last `Focused` or `Blurred` said: a new one comes up key. */
		let windowKey = true

		const REQUIRED_HOOKS: ReadonlyArray<keyof OverlayChromeHooks> = [
			"find",
			"peek",
			"suggestions",
			"switcher",
			"recording",
			"focusPage",
			"giveBackKeyboard",
			"idleFits",
			"exited",
			"syncPrompt",
			"layout",
		]
		const registered = new Set<string>()
		const registerHooks = (next: OverlayChromeHooks) => {
			for (const [key, value] of Object.entries(next)) if (value !== undefined) registered.add(key)
			if (next.find) hooks.find = next.find
			if (next.peek) hooks.peek = next.peek
			if (next.suggestions) hooks.suggestions = next.suggestions
			if (next.switcher) hooks.switcher = next.switcher
			if (next.recording) hooks.recording = next.recording
			if (next.focusPage) hooks.focusPage = next.focusPage
			if (next.giveBackKeyboard) hooks.giveBackKeyboard = next.giveBackKeyboard
			if (next.idleFits) hooks.idleFits = next.idleFits
			if (next.exited) hooks.exited.push(next.exited)
			if (next.syncPrompt) hooks.syncPrompt = next.syncPrompt
			if (next.layout) hooks.layout = next.layout
		}
		const verifyHooks = () => {
			const missing = REQUIRED_HOOKS.filter((name) => !registered.has(name))
			if (missing.length > 0)
				throw new Error(`WindowChrome missing required hooks: ${missing.join(", ")}`)
		}

		return {
			window,
			ui,
			overlayView,
			icons,
			iconUrl,
			extensionIcon,
			extensionFace,
			snapshots,
			tints,
			toasts,
			overlays,
			menus,
			introDeadline,
			showWindow,
			/** Done once the window was first shown, as Bark starts. */
			windowShown: Deferred.await(shown),
			startedIntro,
			openPalette,
			openedSettingsPage,
			takeOverlayKeyboard,
			notify,
			integration: yield* makeDesktopIntegration(window, notify, runtime.runFork, publish),
			registerHooks,
			verifyHooks,
			windowKey: () => windowKey,
			setWindowKey: (next: boolean) => {
				windowKey = next
			},
			fullScreenTab: () => fullScreenTab,
			setFullScreenTab: (next: TabId | null) => {
				fullScreenTab = next
			},
			fullScreenForPage: () => fullScreenForPage,
			setFullScreenForPage: (next: boolean) => {
				fullScreenForPage = next
			},
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
