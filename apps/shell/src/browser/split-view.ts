/**
 * Split View as the browser has it: a tab or a new page shown beside the active tab, a link dropped at a
 * page's edge opening a pane there (`split-link-page.ts`), a tab from the sidebar dropped on the page's drop
 * targets, and the split's own actions: separate, resize, flip, expand a pane, close a pane, focus a pane,
 * swap panes. What a split is, and how its tabs move, is the profile's (`profile.dispatch`).
 */
import type { PageMessage } from "@bark/engine"
import {
	expandedSizes,
	flipped,
	linkDropTarget,
	MAX_SPLIT_TABS,
	Overlay,
	paneMinimum,
	type Split,
	SplitDropTarget,
	proposeSplitDrop,
	tabDropScene,
	SplitId,
	SplitLink,
	splitLinksAllowed,
	type SplitOrientation,
	type SplitSide,
	type TabId,
	type TabZone,
} from "@bark/protocol"
import { MAIN_WINDOW } from "@bark/browser-state"
import { Effect, Equal, type Fiber, Option, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { live, type OpenTab, type Profile } from "../browser-model.ts"
import { type Bounds, splitRoom } from "../layout.ts"
import type { CommandHandlers } from "./commands.ts"

/** The least time between two dropped links opening panes in a window; the page's script waits a little longer. */
const SPLIT_LINK_GAP_MS = 1_000

const decodeSplitLink = Schema.decodeUnknownOption(SplitLink)

export interface SplitViewOptions {
	/** The profile on screen. */
	readonly profile: () => Profile
	readonly profiles: ReadonlyArray<Profile>
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	readonly tabIdOf: (message: PageMessage) => TabId | undefined
	readonly tearingDown: () => boolean
	readonly now: () => number
	readonly overlays: {
		readonly current: () => Overlay | null
		readonly exiting: () => boolean
		readonly replace: (next: Overlay | null) => void
		readonly drop: () => void
	}
	/** The tab whose page is in its own full screen, if one is. */
	readonly fullScreenTab: () => TabId | null
	readonly isShown: (id: TabId) => boolean
	readonly placeOf: (id: TabId) => { readonly zone: TabZone } | undefined
	readonly splitWith: (id: TabId) => Split | undefined
	readonly sidebarVisible: () => boolean
	/** Where the page goes in the window as it is now. */
	readonly pageBounds: () => Bounds
	readonly select: (id: TabId) => void
	readonly focusPane: (id: TabId) => void
	readonly closeAsking: (id: TabId, reopenable: boolean) => void
	readonly openTab: (owner: Profile, url: string, activate: boolean, zone: TabZone) => OpenTab
	readonly addTab: (owner: Profile, zone: TabZone, url: string) => OpenTab
	/** Opens Settings for an address of the browser's own pages; whether `input` was one. */
	readonly openedSettingsPage: (input: string) => boolean
	readonly resolve: (input: string) => string
	/** The sidebar's drag is over: it no longer holds the profile it came from. */
	readonly forgetDrag: () => void
	readonly showTabs: () => void
	readonly layout: () => void
	readonly runFork: <A, E>(effect: Effect.Effect<A, E>) => Fiber.Fiber<A, E>
	readonly publish: () => void
}

export const makeSplitView = (options: SplitViewOptions) => {
	const { tabs, overlays, placeOf, splitWith, select, layout, publish } = options
	const newSplitId = () => SplitId.make(randomUUID())

	/** The split on screen, which the focused pane is in, if the page shows one. */
	const shown = () => {
		const active = options.profile().activeTabId
		return active === null ? undefined : splitWith(active)
	}

	/** The drag is over: the drop targets go at once, with no exit to play. */
	const endDrag = () => {
		if (Overlay.guards.SplitDrop(overlays.current())) overlays.drop()
	}

	/**
	 * Shows `id` in Split View beside the active tab, at the page's `side`: joining the active tab's split,
	 * or making one with it, and focused. It leaves any other split it was in, and comes next to the
	 * split's other tabs in the sidebar, in their zone; already in the split, it moves to that side.
	 * Favorites, another profile's tabs and a fifth tab are refused.
	 */
	const withTab = (id: TabId, side: SplitSide) => {
		// Dropped on the page's edge: the drag is over, and its `dragend` may never come.
		options.forgetDrag()
		endDrag()
		if (
			options
				.profile()
				.dispatch({ _tag: "Split", window: MAIN_WINDOW, id, side, splitId: newSplitId() })
		)
			select(id)
	}

	/**
	 * Opens `url` in a new tab in Split View with the page on screen, focused: at `at` among its panes,
	 * or at the end of the split as Arc puts a new pane, whichever pane has the focus. With nothing to
	 * split, or no room, it is a new tab like any other.
	 */
	const withUrl = (
		url: string,
		at: { readonly index: number; readonly orientation: SplitOrientation } | null,
	) => {
		const profile = options.profile()
		const anchor = profile.activeTabId
		const zone = anchor === null ? undefined : placeOf(anchor)?.zone
		const split = anchor === null ? undefined : splitWith(anchor)
		if (zone === undefined || zone === "Favorite" || (split?.tabs.length ?? 1) >= MAX_SPLIT_TABS) {
			options.openTab(profile, url, true, "Today")
			return
		}
		const id = options.addTab(profile, zone, url).id
		const index = at?.index ?? Infinity
		const orientation = at?.orientation ?? split?.orientation ?? "Horizontal"
		if (
			profile.dispatch({
				_tag: "SplitAt",
				window: MAIN_WINDOW,
				id,
				index,
				orientation,
				splitId: newSplitId(),
			})
		)
			select(id)
	}

	/**
	 * Whether the tab's page can take a dropped link into Split View now: it is on screen with nothing over
	 * it and no page full screen, in a zone that splits and in a split with room. Elsewhere the page keeps
	 * its drops (`split-link-page.ts`).
	 */
	const linksFit = (id: TabId) =>
		overlays.current() === null &&
		!overlays.exiting() &&
		options.fullScreenTab() === null &&
		options.isShown(id) &&
		placeOf(id)?.zone !== "Favorite" &&
		(splitWith(id)?.tabs.length ?? 1) < MAX_SPLIT_TABS
	/**
	 * When a dropped link last opened a pane in the window: one a second at most, whichever page asks, so
	 * the pane a page opens cannot ask at once for the next.
	 */
	let lastLink = Number.NEGATIVE_INFINITY
	/** What each tab's page was last told of `linksFit`, and its page then; a new document is told again. */
	const linksTold = new Map<TabId, { readonly page: unknown; readonly fits: boolean }>()
	/** Tells each tab's page whether it can take a dropped link now, where that changed. */
	const tellLinks = () => {
		for (const [id, open] of tabs) {
			const contents = live(open)
			const told = linksTold.get(id)
			if (contents === undefined) {
				linksTold.delete(id)
				continue
			}
			const fits = linksFit(id)
			// A page not told yet keeps its drops, as one told it cannot split.
			if (told === undefined ? !fits : told.page === contents && told.fits === fits) continue
			linksTold.set(id, { page: contents, fits })
			void options.runFork(contents.run(splitLinksAllowed(fits)).pipe(Effect.ignore))
		}
		for (const id of linksTold.keys()) if (!tabs.has(id)) linksTold.delete(id)
	}

	/**
	 * A link dropped at the edge of the tab `from`'s page (`split-link-page.ts`), opening in Split View
	 * where the drop lands. The page is focused first, as the drop on it would have done.
	 *
	 * Only Bark's isolated world in the page's main frame says this, after a person's drop; still, a page
	 * only ever adds panes to its own split, at most one a second in the window: with no room left, or in
	 * a Favorite, which takes no split, it opens nothing, and a page can never open tabs of its own this
	 * way.
	 */
	const openLink = (from: TabId, { url, ...dropped }: SplitLink) => {
		if (!linksFit(from) || !/^https?:\/\//i.test(url)) return
		const now = options.now()
		if (now - lastLink < SPLIT_LINK_GAP_MS) return
		const split = splitWith(from)
		const page = options.pageBounds()
		const target = linkDropTarget(
			{
				width: page.width,
				height: page.height,
				sizes: split?.sizes ?? [1],
				orientation: split?.orientation ?? "Horizontal",
				full: false,
			},
			(split?.tabs ?? [from]).indexOf(from),
			dropped,
		)
		if (target === undefined) return
		lastLink = now
		options.focusPane(from)
		withUrl(url, target)
	}

	/** Ends the split: its tabs are rows of their own again, and the focused one stays on screen. */
	const separate = (owner: Profile, id: SplitId) => {
		owner.dispatch({ _tag: "Separate", id })
		if (owner === options.profile()) options.showTabs()
		publish()
	}

	const resize = (id: SplitId, sizes: ReadonlyArray<number>) => {
		for (const owner of options.profiles) owner.dispatch({ _tag: "Resize", id, sizes })
		layout()
		publish()
	}

	/** Swap Panes: two panes of a split trade places, each keeping the other's share of the split. */
	const swap = (a: TabId, b: TabId) => {
		const owner = tabs.get(a)?.profile
		if (owner === undefined || !owner.dispatch({ _tag: "Swap", a, b })) return
		if (owner === options.profile()) layout()
		publish()
	}

	/** Separate Split: the split on screen ends. */
	const separateShown = () => {
		const split = shown()
		if (split !== undefined) separate(options.profile(), split.id)
	}

	/** Flip Split View: the panes side by side become stacked top to bottom, or back. */
	const flip = () => {
		const split = shown()
		if (split === undefined) return
		options.profile().dispatch({ _tag: "Orient", id: split.id, orientation: flipped(split.orientation) })
		layout()
		publish()
	}

	/**
	 * Expand Current Split, as Arc's: the focused pane takes everything the others leave, and they keep
	 * the shortest a pane can be. It is kept as the split's shares, so a drag on a divider or a
	 * double-click on one takes the split out of it.
	 */
	const expandPane = () => {
		const split = shown()
		const focused = options.profile().activeTabId
		if (split === undefined || focused === null) return
		const room = splitRoom(options.pageBounds(), split.tabs.length, split.orientation)
		const index = split.tabs.indexOf(focused)
		const count = split.tabs.length
		resize(split.id, expandedSizes(count, index, room, paneMinimum(room, count)))
	}

	/**
	 * Close Split View Pane (⌃⇧−): the focused pane's tab closes like any tab, and the split keeps the
	 * others. A Pinned tab stays pinned and only leaves the split, since closing it would only rest it.
	 */
	const closePane = () => {
		const profile = options.profile()
		const focused = profile.activeTabId
		if (focused === null || shown() === undefined) return
		if (placeOf(focused)?.zone !== "Pinned") return options.closeAsking(focused, true)
		// Its neighbour takes the focus, and the keyboard with it.
		profile.dispatch({ _tag: "Leave", id: focused })
		const neighbour = profile.activeTabId
		if (neighbour !== null) select(neighbour)
	}

	/** ⌃⇧1 to ⌃⇧4: focuses the split's pane at that place, as Arc's do, its page taking the keyboard. */
	const focusPaneAt = (index: number) => {
		const id = shown()?.tabs[index]
		if (id !== undefined) select(id)
	}

	/**
	 * The dragged tab was let go on the page: a new pane where the drop opened one, or in the place of
	 * the pane it was let go on, which goes back to the sidebar. Either way it is focused.
	 */
	const dropIn = (id: TabId, target: SplitDropTarget) => {
		options.forgetDrag()
		const profile = options.profile()
		const done = SplitDropTarget.match(target, {
			Insert: ({ index, orientation }) =>
				profile.dispatch({
					_tag: "SplitAt",
					window: MAIN_WINDOW,
					id,
					index,
					orientation,
					splitId: newSplitId(),
				}),
			Replace: ({ index }) => profile.dispatch({ _tag: "Replace", window: MAIN_WINDOW, id, index }),
		})
		endDrag()
		if (done) select(id)
	}

	const commands: CommandHandlers<
		| "HoverSplitDrop"
		| "DropInSplit"
		| "DropTabOnPage"
		| "SplitWithTab"
		| "SplitWithNewTab"
		| "ResizeSplit"
	> = {
		// Where the dragged tab would land now, which the page shows; only a change is published.
		HoverSplitDrop: ({ target }) => {
			const current = overlays.current()
			if (!Overlay.guards.SplitDrop(current) || Equal.equals(current.target, target)) return
			overlays.replace(Overlay.cases.SplitDrop.make({ tab: current.tab, target }))
			layout()
		},
		DropInSplit: ({ id, target }) => dropIn(id, target),
		DropTabOnPage: ({ id, point }) => {
			const current = overlays.current()
			if (!Overlay.guards.SplitDrop(current) || current.tab !== id) return
			const scene = tabDropScene(shown(), id, options.sidebarVisible())
			const target = proposeSplitDrop({ ...scene, ...point }, point.x, point.y, current.target)
			if (target) dropIn(id, target)
		},
		SplitWithTab: ({ id, side }) => withTab(id, side),
		// Opens the typed address or search in a new tab at the end of the active tab's split.
		SplitWithNewTab: ({ input }) => {
			if (!options.openedSettingsPage(input)) withUrl(options.resolve(input), null)
		},
		ResizeSplit: ({ id, sizes }) => resize(id, sizes),
	}

	return {
		shown,
		endDrag,
		withTab,
		withUrl,
		separate,
		swap,
		separateShown,
		flip,
		expandPane,
		closePane,
		focusPaneAt,
		tellLinks,
		/** The tab's page has a new document, which has not been told whether it can split. */
		newDocument: (id: TabId) => linksTold.delete(id),
		/**
		 * BOUNDARY: a tab's page asking for a link dropped at its edge to open in Split View
		 * (`split-link-page.ts`), decoded before use.
		 */
		receiveLink: (message: PageMessage) => {
			const id = options.tabIdOf(message)
			const link = decodeSplitLink(message.payload)
			if (id === undefined || !tabs.has(id) || options.tearingDown() || Option.isNone(link)) return
			openLink(id, link.value)
		},
		commands,
	}
}
