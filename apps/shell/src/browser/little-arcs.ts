/**
 * Little Arcs: a link from another app opens in a small window of its own, as Arc's does, with a toolbar
 * (the UI's build) to go back, copy the link, open it in another profile, or grow it into the main window as
 * a tab. The windows are this module's; the browser lays out its own window and tabs.
 */
import type {
	ContextMenuRequest,
	HostWindow,
	Page,
	PageEvent,
	PressKeys,
	UiHostDefinition,
	View,
	WindowHostDefinition,
	WindowOptions,
	WindowShortcut,
} from "@bark/engine"
import type { Desktop } from "@bark/engine/desktop"
import {
	cleanUrl,
	type LinkKeys,
	type LittleArcNavigation,
	LITTLE_ARC_TOOLBAR_HEIGHT,
	LittleArcId,
	littleLoadsInPlace,
	LITTLE_MOVE_MENU_HEADER,
	LITTLE_MOVE_MENU_INSET,
	LITTLE_MOVE_MENU_WIDTH,
	littleMoveAddress,
	littleMoveListHeight,
	littleMoveRows,
	type ProfileId,
	type TabId,
	type TabZone,
	type ToastKind,
} from "@bark/protocol"
import { type Clock, Effect, type Fiber, Match, Option } from "effect"
import { forEachEvent } from "@bark/engine"
import type { LittleArcWindow, OpenTab, Profile, SleepingTab } from "../browser-model.ts"
import { littleArcGrowth, littleArcPageBounds, sidebarEasing } from "../layout.ts"
import { opensFromPage, sameSite } from "../link-sites.ts"
import { markdownLink } from "../markdown.ts"
import { webAddress } from "../web-address.ts"
import { frames } from "./animation.ts"
import { TOAST_MS } from "./toast.ts"

/** The UI's build draws a Little Arc's toolbar when it is loaded with this and the window's id. */
const littleArcQuery = (id: LittleArcId) => ({ view: "little", id })
/** A Little Arc opens small, as Arc's does: a glance at a link, not a second browser. */
const LITTLE_ARC_WIDTH = 960
const LITTLE_ARC_HEIGHT = 700
/**
 * How long a Little Arc takes to grow into the main window on Open in Bark, its page live all the way, so
 * the page arrives at the size it has as a tab rather than being laid out again once it is there.
 */
const LITTLE_ARC_GROW_MS = 300
/**
 * How long after a person's press on a page (`PageEvent.MouseDown`) its link script's click still counts: the
 * script takes a click only within a second of its press (`link-page.ts`), and the click takes a moment
 * more to cross.
 */
export const PRESS_TO_CLICK_MS = 2_000

export interface LittleArcsOptions {
	readonly tearingDown: () => boolean
	readonly clock: Clock.Clock
	readonly runFork: <A, E>(effect: Effect.Effect<A, E>) => Fiber.Fiber<A, E>
	readonly desktop: Desktop["Service"]
	readonly windowHost: WindowHostDefinition
	readonly uiHost: UiHostDefinition
	/** The main window. */
	readonly window: HostWindow
	readonly profiles: ReadonlyArray<Profile>
	/** The profile a link from another app opens in: the one shown before the Private one. */
	readonly publicProfile: () => Profile
	readonly shortcutsFor: (role: WindowOptions["role"]) => ReadonlyMap<string, WindowShortcut>
	/** A page of `owner`'s that may become a tab's. */
	readonly loosePage: (owner: Profile) => View
	readonly closeLoosePage: (view: View) => void
	readonly publish: () => void
	readonly openLink: (owner: Profile, url: string, activate: boolean) => OpenTab
	readonly openTab: (owner: Profile, url: string, activate: boolean, zone: TabZone) => OpenTab
	readonly addTab: (owner: Profile, zone: TabZone, page: SleepingTab) => OpenTab
	/** Makes `view` the tab's page. */
	readonly attach: (open: OpenTab, view: View) => void
	readonly select: (id: OpenTab["id"]) => void
	readonly hearPresses: (contents: Page) => void
	readonly watch: (contents: Page, handle: (event: PageEvent) => Effect.Effect<void>) => Fiber.Fiber<void>
	/** Where a modified click opens from a page that is no tab's (`linkOpeners` in `browser.ts`). */
	readonly linkOpeners: WeakMap<
		Page,
		{
			readonly owner: Profile
			readonly open: (url: string, activate: boolean, keys: LinkKeys, top: boolean) => void
		}
	>
	/** When a person last pressed on each page, and the keys they held. */
	readonly pressedAt: WeakMap<Page, { readonly at: number; readonly keys: PressKeys }>
	/** The link the pointer is over in each page's top frame. */
	readonly pagePointed: WeakMap<Page, string>
	readonly contextMenu: (contents: Page, request: ContextMenuRequest, owner: Profile) => void
	/** Shows the window, unless agents launched Bark out of sight. */
	readonly showIn: (target: HostWindow) => void
	/** The active tab's left edge in the main window: the sidebar may be sliding. */
	readonly tabLeft: () => number
	/** Where the page's top edge is in the main window, which it never grows into in full screen. */
	readonly pageTop: () => number
	/** The id of the next toast, the main window's or a Little Arc's. */
	readonly nextToastId: () => number
	/** Whether the Little Arc's page waits on a permission prompt (`site-permissions.ts`). */
	readonly promptWaiting: (id: LittleArcId) => boolean
	/** The Little Arc's page went (it navigated, or the window closed): what it waits on is refused. */
	readonly promptsLeft: (id: LittleArcId) => void
	/** The Little Arc's page became the tab's: what it waits on is asked in the tab. */
	readonly promptsMoved: (id: LittleArcId, tab: TabId) => void
	/** Escape in the Little Arc's page: dismisses the prompt over it; whether there was one. */
	readonly promptDismissed: (id: LittleArcId) => boolean
	/** A frame left the Little Arc's page: what it asked is refused. */
	readonly framesLeft: (id: LittleArcId) => void
}

/** Where a Little Arc's permission prompt is laid: over the page, the whole width under the toolbar. */
const littlePromptBounds = (width: number, height: number) => ({
	x: 0,
	y: LITTLE_ARC_TOOLBAR_HEIGHT,
	width,
	height: Math.max(0, height - LITTLE_ARC_TOOLBAR_HEIGHT),
})

export const makeLittleArcs = (options: LittleArcsOptions) => {
	const {
		tearingDown,
		clock,
		runFork,
		desktop,
		windowHost,
		uiHost,
		window,
		profiles,
		publicProfile,
		shortcutsFor,
		loosePage,
		closeLoosePage,
		publish,
		openLink,
		openTab,
		addTab,
		attach,
		select,
		hearPresses,
		watch,
		linkOpeners,
		pressedAt,
		pagePointed,
		contextMenu,
		showIn,
		tabLeft,
		pageTop,
		nextToastId,
		promptWaiting,
		promptsLeft,
		promptsMoved,
		promptDismissed,
		framesLeft,
	} = options
	const littleArcs = new Map<LittleArcId, LittleArcWindow>()
	let lastLittleArcId = 0

	// The person who goes from a Little Arc to another window of Bark's is there to stay: its link's app no
	// longer gets the focus back. A window that had the keyboard before the Little Arc did (the main one, as
	// macOS brings Bark forward for the link) took it from none.
	windowHost.onFocused((focused) => {
		for (const little of littleArcs.values()) {
			if (little.window === focused) little.focused = true
			else if (little.focused) little.source = null
		}
	})

	/** The Little Arc whose window has the keyboard, if one does. */
	const focusedLittleArc = () => {
		const focused = windowHost.focusedWindow()
		return [...littleArcs.values()].find((little) => little.window === focused)
	}

	/**
	 * Opens a link from another app in a Little Arc, as Arc does: a small window of its own, in the
	 * profile on screen, with a toolbar to go back, copy the link, or move the page into the main window.
	 * `from` is the app the link came from, which gets the focus back once the Little Arc closes.
	 */
	const openLittleArc = (url: string, from?: string) => {
		if (tearingDown()) return
		lastLittleArcId += 1
		const id = LittleArcId.make(String(lastLittleArcId))
		// A link from another app is not private: it opens in the profile shown before the Private one.
		const owner = publicProfile()
		const littleWindow = windowHost.createWindow({
			role: "little",
			shortcuts: shortcutsFor("little"),
			size: { width: LITTLE_ARC_WIDTH, height: LITTLE_ARC_HEIGHT },
			minimumSize: { width: 420, height: 320 },
			center: true,
			// The green button zooms rather than going full screen: made big, it becomes a tab (below).
			fullScreenable: false,
			buttons: { x: 14, y: 13 },
		})
		// The toolbar is the whole window, under the page: its colour frames the page as the sidebar's does.
		const toolbar = uiHost.createUiView("little")
		const view = loosePage(owner)
		view.setBorderRadius(8)
		littleWindow.addView(toolbar)
		littleWindow.addView(view)
		const little: LittleArcWindow = {
			id,
			owner,
			window: littleWindow,
			toolbar,
			view,
			favicon: null,
			toast: null,
			toastWait: undefined,
			lastUsed: clock.currentTimeMillisUnsafe(),
			opened: url,
			source: from ?? null,
			focused: false,
			move: null,
		}
		littleArcs.set(id, little)
		const current = () => littleArcs.get(id) === little
		const place = () => {
			const { width, height } = littleWindow.contentSize()
			toolbar.setBounds({ x: 0, y: 0, width, height })
			// Moved into the main window, the page is laid out there: the window may still be zooming.
			// Growing into it, the page is laid out by the growth.
			if (current() && little.growth === undefined)
				view.setBounds(littleArcPageBounds(width, height, LITTLE_ARC_TOOLBAR_HEIGHT))
			placeLittleMove(little)
			little.prompt?.setBounds(littlePromptBounds(width, height))
		}
		place()
		littleWindow.onResize(place)
		// Before the window goes: macOS would bring another of Bark's forward in its place.
		littleWindow.beforeClose(() => {
			if (little.source !== null && little.focused && !tearingDown())
				littleWindow.giveFocusBack(little.source)
		})
		runFork(
			forEachEvent(
				littleWindow.events,
				(event) =>
					Effect.sync(() =>
						Match.value(event).pipe(
							Match.tags({
								Focused: () => void (little.lastUsed = clock.currentTimeMillisUnsafe()),
								// The "Open in" menu closes as a menu does once its window goes behind another.
								Blurred: () => {
									little.lastUsed = clock.currentTimeMillisUnsafe()
									if (little.move !== null) showLittleMove(id, false)
								},
								// As in Arc, a Little Arc made big (the green button, or a double-click on its title
								// bar) is wanted as a tab: its page moves into the main window. macOS says so from
								// inside the resize, so the window is closed once that has returned.
								Maximized: () =>
									void setImmediate(() => {
										if (current() && !tearingDown()) openLittleArcInWindow(id)
									}),
								Closed: () => {
									little.toastWait?.interruptUnsafe()
									little.growth?.interruptUnsafe()
									little.menu?.page.close()
									little.prompt?.page.close()
									// Moved into the main window, its requests went with the page to the tab.
									if (current()) promptsLeft(id)
									// Moved into the main window, the page lives on as a tab; only the toolbar goes.
									if (current()) {
										littleArcs.delete(id)
										closeLoosePage(view)
									}
									toolbar.page.close()
									publish()
								},
							}),
							Match.orElse(() => undefined),
						),
					),
				"A Little Arc's window event",
			),
		)

		const contents = view.page
		// A ⌘-clicked link opens a tab behind, in the main window, as Arc's Little Arc does.
		const openFromLittle = (target: string, activate: boolean) => {
			openLink(owner, target, activate)
			if (activate) window.focus()
		}
		hearPresses(contents)
		// A click on the page closes the "Open in" menu over it, as a click outside any menu does.
		watch(contents, (event) =>
			Effect.sync(() => {
				if (event._tag === "MouseDown" && current() && little.move !== null) showLittleMove(id, false)
			}),
		)
		linkOpeners.set(contents, {
			owner,
			// ⇧ loads the link here, as Arc does; ⌥ and ⌥⌘ open a tab, the main window's to split.
			open: (target, activate, keys, top) => {
				if (!current()) return
				if (keys.shift && top) contents.load(target)
				else openFromLittle(target, activate)
			},
		})
		/**
		 * Whether `target` is the link a person just clicked in the Little Arc's top frame: the link the
		 * pointer is over there (`pagePointed`), with a plain press on the page a moment before, which the
		 * host says and no script can (`Pressed`). Linux's Chromium says every popup asks for a tab in
		 * front, so the disposition alone can't say it was a link.
		 */
		const clickedThere = (target: string) => {
			const press = pressedAt.get(contents)
			const pointed = pagePointed.get(contents)
			if (press === undefined || pointed === undefined || pointed === "") return false
			if (clock.currentTimeMillisUnsafe() - press.at > PRESS_TO_CLICK_MS) return false
			if (press.keys.shift || press.keys.alt || press.keys.meta || press.keys.ctrl) return false
			if (webAddress(target)?.href !== pointed) return false
			pressedAt.delete(contents)
			return true
		}
		contents.handle({
			openWindow: (target, disposition) => {
				if (!opensFromPage(target)) return "Deny"
				if (disposition === "NewWindow") return "Allow"
				// A person's click on a link in the top frame that asks for a tab in front (target=_blank)
				// stays in the Little Arc, which has no tabs: one more window for each would pile up. What a
				// script opens (a sign-in, a payment's 3-D Secure, "continue in a new tab") and anything from
				// an iframe opens in the main window, as before, and the page that waits on it stays.
				if (
					disposition !== "BackgroundTab" &&
					littleLoadsInPlace(target, true) &&
					clickedThere(target)
				) {
					contents.load(target)
					return "Deny"
				}
				openFromLittle(target, disposition !== "BackgroundTab")
				return "Deny"
			},
			// As in a tab, Escape in the page dismisses the prompt over it.
			keyDown: (key) =>
				key === "Escape" && current() && little.prompting === true && promptDismissed(id),
		})
		// Moved into the main window, the page is the tab's to hear (`attach`).
		const watcher = watch(contents, (event) =>
			Effect.suspend(() =>
				current()
					? Match.value(event).pipe(
							Match.tags({
								StartedLoading: () => Effect.sync(publish),
								StoppedLoading: () => Effect.sync(publish),
								TitleChanged: () => Effect.sync(publish),
								Navigated: () =>
									Effect.sync(() => {
										little.lastUsed = clock.currentTimeMillisUnsafe()
										// What the last page asked is not this one's to answer.
										promptsLeft(id)
										publish()
									}),
								NavigatedInPage: () => Effect.sync(publish),
								// What a frame that left the page asked is not answered.
								FrameNavigated: ({ mainFrame }) =>
									Effect.sync(() => {
										if (!mainFrame) framesLeft(id)
									}),
								// The page that asked is gone: its requests are refused, its grants end.
								RendererGone: () => Effect.sync(() => promptsLeft(id)),
								// "None" while the page loads keeps the icon last seen on the page or its site.
								FaviconsChanged: ({ favicons }) =>
									owner.icons
										.resolve(contents.url(), Option.fromUndefinedOr(favicons[0]))
										.pipe(
											Effect.map((icon) => {
												little.favicon = Option.getOrNull(icon)
												publish()
											}),
										),
								ContextMenu: ({ request }) =>
									Effect.sync(() => contextMenu(contents, request, owner)),
								Destroyed: () =>
									Effect.sync(() => {
										if (!littleWindow.isDestroyed()) littleWindow.close()
									}),
							}),
							Match.orElse(() => Effect.void),
						)
					: Effect.void,
			),
		)
		little.watcher = watcher

		uiHost.loadUi(toolbar, littleArcQuery(id))
		contents.load(url)
		// Like the main window, it stays out of sight for agents' `hidden` and `background` launches.
		showIn(littleWindow)
		contents.focus()
		publish()
	}

	/** The profiles a Little Arc's page can move to: any but Private, as the sidebar orders them. */
	const littleMoveProfiles = () =>
		profiles.filter((each) => !each.private).map((each) => ({ id: each.id, name: each.name }))

	/**
	 * Lays the "Open in" menu's view over the Little Arc's page at its top right corner, as Arc does,
	 * as tall as its rows: 46 for the search, then 46 a row up to 350, or 64 for No results. In a Little Arc
	 * shorter than that, it is as tall as the window lets it be, and its rows scroll.
	 */
	const placeLittleMove = (little: LittleArcWindow) => {
		const { menu, move } = little
		if (menu === undefined || move === null) return
		const rows = littleMoveRows(littleMoveProfiles(), little.owner.id, move.search).length
		const { width, height } = little.window.contentSize()
		const room = Math.max(LITTLE_MOVE_MENU_HEADER, height - 2 * LITTLE_MOVE_MENU_INSET)
		menu.setBounds({
			x: Math.max(0, width - LITTLE_MOVE_MENU_INSET - LITTLE_MOVE_MENU_WIDTH),
			y: LITTLE_MOVE_MENU_INSET,
			width: LITTLE_MOVE_MENU_WIDTH,
			height: Math.min(room, LITTLE_MOVE_MENU_HEADER + littleMoveListHeight(rows)),
		})
	}

	/** Opens the Little Arc's "Open in" menu (⇧⌘O, its ⌄) over its page, or closes it. */
	const showLittleMove = (id: LittleArcId, shown: boolean) => {
		const little = littleArcs.get(id)
		if (little === undefined || little.growth !== undefined) return
		if (!shown) {
			if (little.move === null) return
			little.move = null
			if (little.menu !== undefined) little.window.removeView(little.menu)
			little.view.page.focus()
			return publish()
		}
		if (little.move !== null) return
		little.move = { search: "" }
		if (little.menu === undefined) {
			little.menu = uiHost.createUiView("littleMenu")
			uiHost.loadUi(little.menu, { view: "little-menu", id })
		}
		// Over the page, which it covers in part.
		little.window.addView(little.menu)
		placeLittleMove(little)
		little.menu.page.focus()
		publish()
	}

	/**
	 * Lays each Little Arc's permission prompt over its page while the page waits on one, as the main
	 * window's hangs from its address bar, and takes it away once the page waits on nothing. The prompt's
	 * view covers the page, under the toolbar, so a press on the page outside its card dismisses it, as in
	 * the main window, and the toolbar's buttons still work; the page keeps the keyboard (Escape dismisses).
	 * A Little Arc growing into the main window shows none: its page's requests go to the tab it becomes.
	 */
	const syncLittlePrompts = () => {
		if (tearingDown()) return
		for (const little of littleArcs.values()) {
			if (little.window.isDestroyed()) continue
			const waiting = little.growth === undefined && promptWaiting(little.id)
			if (waiting === (little.prompting === true)) continue
			little.prompting = waiting
			if (!waiting) {
				if (little.prompt !== undefined) little.window.removeView(little.prompt)
				continue
			}
			// The menu would sit over the prompt, which is what the page waits on.
			showLittleMove(little.id, false)
			if (little.prompt === undefined) {
				little.prompt = uiHost.createUiView("littlePrompt")
				uiHost.loadUi(little.prompt, { view: "little-prompt", id: little.id })
			}
			little.window.addView(little.prompt)
			const { width, height } = little.window.contentSize()
			little.prompt.setBounds(littlePromptBounds(width, height))
		}
		publish()
	}

	const searchLittleMove = (id: LittleArcId, search: string) => {
		const little = littleArcs.get(id)
		if (little?.move == null) return
		little.move = { search }
		placeLittleMove(little)
		publish()
	}

	/**
	 * Moves a Little Arc's page to a profile from its "Open in" menu. To its own profile, the page moves
	 * as it is (Open in Bark). Another profile cannot take the page, which holds its own profile's
	 * cookies: it loads the link anew (`littleMoveAddress`) in a Today tab there, and the Little Arc goes.
	 */
	const moveLittleArc = (id: LittleArcId, to: ProfileId) => {
		const little = littleArcs.get(id)
		const target = profiles.find((each) => each.id === to && !each.private)
		if (little === undefined || target === undefined || little.growth !== undefined) return
		showLittleMove(id, false)
		if (target === little.owner) return openLittleArcInWindow(id)
		const contents = little.view.page
		const alive = !contents.isDestroyed()
		const shown = alive ? contents.url() : ""
		const address = littleMoveAddress({
			opened: little.opened,
			shown,
			elsewhere: little.opened !== null && !sameSite(little.opened, shown),
			wentOn: alive && contents.canGoBack(),
		})
		little.source = null
		openTab(target, address, true, "Today")
		window.focus()
		if (!little.window.isDestroyed()) little.window.close()
	}

	/**
	 * Moves a Little Arc's page into the main window as a Today tab, as it is. As in Arc, the Little Arc
	 * first grows over the main window, its page into the place the tab takes there, so the page shows
	 * all the way and is already laid out at its new size when it moves. With nothing to grow into (the
	 * main window hidden, minimized or in a full screen Space of its own), or Reduce Motion on, it moves
	 * at once.
	 */
	const openLittleArcInWindow = (id: LittleArcId) => {
		const little = littleArcs.get(id)
		if (little === undefined || little.growth !== undefined || little.view.page.isDestroyed()) return
		// The person keeps the page in Bark, even if they close it while it grows.
		little.source = null
		// The page moves as it is; the menu that would have moved it goes.
		showLittleMove(id, false)
		if (
			desktop.prefersReducedMotion() ||
			!window.isVisible() ||
			window.isMinimized() ||
			window.isFullScreen()
		)
			return moveLittleArcIntoWindow(little)
		const from = little.window.contentBounds()
		const gone = () => tearingDown() || littleArcs.get(id) !== little || little.view.page.isDestroyed()
		// The prompt goes as the Little Arc grows; the tab asks what the page still waits on.
		const grows = (growth: Fiber.Fiber<void>) => {
			little.growth = growth
			syncLittlePrompts()
		}
		const grow = (progress: number) => {
			// Closed meanwhile (`Closed` interrupts it too), or the browser is going: the frames stop.
			if (gone()) return little.growth?.interruptUnsafe()
			// The main window is read each frame, and so is the tab's left edge: the sidebar may be sliding.
			const { window: bounds, page } = littleArcGrowth(
				from,
				window.contentBounds(),
				LITTLE_ARC_TOOLBAR_HEIGHT,
				tabLeft(),
				pageTop(),
				sidebarEasing(progress),
			)
			little.window.setContentBounds(bounds)
			little.view.setBounds(page)
		}
		grows(
			runFork(
				frames(LITTLE_ARC_GROW_MS, grow).pipe(
					Effect.andThen(
						Effect.sync(() => {
							if (!gone()) moveLittleArcIntoWindow(little)
						}),
					),
				),
			),
		)
	}

	/**
	 * Makes a Little Arc's page a Today tab in the main window and closes the Little Arc. The main window
	 * comes forward with the page on screen before the Little Arc goes, so nothing blank shows between.
	 */
	const moveLittleArcIntoWindow = (little: LittleArcWindow) => {
		if (littleArcs.get(little.id) !== little || little.view.page.isDestroyed()) return
		littleArcs.delete(little.id)
		little.watcher?.interruptUnsafe()
		little.window.removeView(little.view)
		const contents = little.view.page
		const open = addTab(little.owner, "Today", {
			url: contents.url(),
			title: contents.title(),
			favicon: little.favicon,
		})
		attach(open, little.view)
		// What the page waits on is asked in the tab now, which is shown.
		if (little.prompt !== undefined) little.window.removeView(little.prompt)
		little.prompting = false
		promptsMoved(little.id, open.id)
		select(open.id)
		window.show()
		window.focus()
		little.window.close()
	}

	/** Says what was done in a Little Arc, in its toolbar, for as long as the main window's toast shows. */
	const showLittleArcToast = (little: LittleArcWindow, kind: ToastKind) => {
		little.toast = { id: nextToastId(), kind }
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
	const copyLittleArcUrl = (
		little: LittleArcWindow,
		kind: "CopiedUrl" | "CopiedMarkdownUrl" | "CopiedCleanUrl",
	) => {
		const contents = little.view.page
		if (contents.isDestroyed()) return
		desktop.writeText(
			Match.value(kind).pipe(
				Match.when("CopiedUrl", () => contents.url()),
				Match.when("CopiedMarkdownUrl", () => markdownLink(contents.title(), contents.url())),
				Match.when("CopiedCleanUrl", () => cleanUrl(contents.url())),
				Match.exhaustive,
			),
		)
		showLittleArcToast(little, kind)
	}

	const navigateLittleArc = (id: LittleArcId, navigation: LittleArcNavigation) => {
		const contents = littleArcs.get(id)?.view.page
		if (contents === undefined || contents.isDestroyed()) return
		Match.value(navigation).pipe(
			Match.when("Back", () => contents.goBack()),
			Match.when("Forward", () => contents.goForward()),
			Match.when("Reload", () => contents.reload()),
			Match.exhaustive,
		)
	}

	return {
		/** The Little Arcs open now. */
		windows: littleArcs as ReadonlyMap<LittleArcId, LittleArcWindow>,
		focusedLittleArc,
		openLittleArc,
		littleMoveProfiles,
		showLittleMove,
		syncLittlePrompts,
		searchLittleMove,
		moveLittleArc,
		openLittleArcInWindow,
		showLittleArcToast,
		copyLittleArcUrl,
		navigateLittleArc,
	}
}
