import type { HostWindow, View } from "@bark/engine"
import {
	type SidebarSide,
	SIDEBAR_MIN_WIDTH,
	type TabId,
	type Split,
	CONTENT_INSET,
	pageTopOf,
	type AddressBarPlace,
} from "@bark/protocol"
import { Match } from "effect"
import type { OpenTab } from "./browser-model.ts"
import {
	findBounds,
	peekBounds,
	sidePanelBounds,
	splitBounds,
	tabBounds,
	toastBounds,
	zoomToastBounds,
} from "./layout.ts"

interface Scene {
	readonly shown: readonly OpenTab[]
	readonly active: TabId | null
	readonly split: Split | undefined
	readonly fullScreen: TabId | null
	readonly driving: readonly OpenTab[]
	readonly sidePanel: View | undefined
	readonly peek: View | undefined
	/**
	 * An extension's toolbar popup, where the browser placed it: over the pages, and under the overlay when
	 * that is shown, so the command palette or a menu is not hidden behind it.
	 */
	readonly popup: View | undefined
	readonly overlayShown: boolean
	readonly overlayFits: "Window" | "FindBar" | "Toast"
	readonly splitDrop: boolean
	readonly findTab: TabId | null
	readonly cornerToast: boolean
	readonly sidebar: { space: number; exposed: number; side: SidebarSide }
	readonly drawnButtons: boolean
	readonly addressBar: AddressBarPlace
}

/** All layers of the main window, back to front. A view is present at most once. */
export const layerOrder = <A>(layers: {
	ui: A
	overlay: A
	overlayShown: boolean
	peek?: A
	popup?: A
	panel?: A
	full?: A
	background: readonly A[]
	shown: readonly A[]
	capturing: readonly A[]
}) => {
	const { ui, overlay, overlayShown, peek, popup, panel, full, background, shown, capturing } = layers
	const order: A[] = []
	if (!overlayShown) order.push(overlay)
	order.push(...capturing, ui, ...background, ...shown.filter((view) => view !== full))
	if (panel !== undefined) order.push(panel)
	if (full !== undefined) order.push(full)
	if (popup !== undefined) order.push(popup)
	if (overlayShown) order.push(overlay)
	if (peek !== undefined) order.push(peek)
	return order
}

/** Reconcile only the main window. Detached tabs keep their pages and sessions until put to sleep. */
export const makeViewReconciler = (
	window: HostWindow,
	ui: View,
	overlay: View,
	read: () => Scene,
	hooks: {
		hide: (tab: OpenTab) => void
		show: (tab: OpenTab) => void
		publish: () => void
		closing: () => boolean
	},
) => {
	let presented: readonly OpenTab[] = []
	let lastPanel = ""
	let lastOffset: number | undefined
	let lastVisible: boolean | undefined
	const capturing = new Map<View, symbol>()
	const stack = (scene: Scene) => {
		const shown = scene.shown.flatMap((tab) => tab.view ?? [])
		const background = scene.driving.flatMap((tab) =>
			tab.view && !shown.includes(tab.view) ? [tab.view] : [],
		)
		for (const view of [...shown, ...background]) capturing.delete(view)
		const wanted = layerOrder({
			ui,
			overlay,
			overlayShown: scene.overlayShown,
			peek: scene.peek,
			popup: scene.popup,
			panel: scene.sidePanel,
			full: scene.shown.find((tab) => tab.id === scene.fullScreen)?.view ?? undefined,
			background,
			shown,
			capturing: [...capturing.keys()],
		})
		const actual = [...window.views()]
		for (const view of actual) if (!wanted.includes(view)) window.removeView(view)
		const kept = actual.filter((view) => wanted.includes(view))
		// Raising the overlay alone avoids moving every native page below it.
		if (scene.overlayShown && kept[0] === overlay) {
			kept.shift()
			const index = Math.min(kept.length, wanted.indexOf(overlay))
			kept.splice(index, 0, overlay)
			window.addView(overlay, index)
		}
		wanted.forEach((view, index) => {
			if (kept[index] === view) return
			const from = kept.indexOf(view)
			if (from >= 0) kept.splice(from, 1)
			kept.splice(index, 0, view)
			window.addView(view, index)
		})
	}
	const geometry = (scene: Scene, width: number, height: number) => {
		const top = pageTopOf(scene.addressBar)
		const area = tabBounds(width, height, scene.sidebar.space, top, scene.sidebar.side)
		const panel = sidePanelBounds(area, scene.addressBar === "TopBar" ? CONTENT_INSET : top)
		const page = scene.sidePanel ? panel.tabs : area
		return { page, panel }
	}
	const place = (scene: Scene, whole: boolean) => {
		const { width, height } = window.contentSize()
		const { page, panel } = geometry(scene, width, height)
		const panes = scene.split ? splitBounds(page, scene.split.sizes) : [page]
		const pane = (id: TabId | null) => panes[scene.shown.findIndex((tab) => tab.id === id)] ?? page
		const frame = { x: 0, y: 0, width, height }
		const { side, exposed, space } = scene.sidebar
		const right = side === "Right"
		// AppKit also anchors its sharing indicator here. On the left keep room for navigation.
		const fits = exposed >= (right ? 96 : SIDEBAR_MIN_WIDTH)
		const buttons = !scene.drawnButtons && (scene.addressBar !== "Sidebar" || fits)
		const offset = buttons && right && fits ? Math.max(0, width - exposed) : 0
		if (lastOffset !== offset || lastVisible !== buttons) {
			window.setWindowButtons(buttons, offset)
			lastOffset = offset
			lastVisible = buttons
		}
		// During a hover slide only the visible portion changes. Each pane keeps its viewport.
		const placePage = (view: View, bounds: typeof frame) => {
			if (scene.fullScreen !== null || exposed <= space) return view.setBounds(bounds)
			const x = right ? 0 : Math.min(bounds.width, Math.max(0, exposed - bounds.x))
			const end = right ? Math.min(bounds.width, width - exposed - bounds.x) : bounds.width
			const visible = Math.max(0, end - x)
			view.setBounds(
				bounds,
				visible === bounds.width ? undefined : { x, y: 0, width: visible, height: bounds.height },
			)
		}
		if (whole) {
			ui.setBounds(frame)
			overlay.setBounds(
				Match.value(scene.overlayFits).pipe(
					Match.when("FindBar", () => findBounds(pane(scene.findTab ?? scene.active))),
					Match.when("Toast", () =>
						scene.cornerToast ? zoomToastBounds(pane(scene.active)) : toastBounds(page),
					),
					Match.when("Window", () => (scene.splitDrop ? page : frame)),
					Match.exhaustive,
				),
			)
		}
		// A driven page must fit inside the first pane, out of the split's gaps.
		for (const tab of scene.driving) if (!scene.shown.includes(tab)) tab.view?.setBounds(panes[0] ?? page)
		for (const tab of scene.shown) {
			if (tab.view) placePage(tab.view, tab.id === scene.fullScreen ? frame : pane(tab.id))
			if (whole) tab.view?.setVisible(tab.problem === null)
		}
		if (scene.peek) {
			scene.peek.setBounds(peekBounds(page).page)
			hooks.publish()
		}
		if (scene.sidePanel) {
			placePage(scene.sidePanel, panel.page)
			if (whole) scene.sidePanel.setVisible(scene.fullScreen === null)
			const { x, y, width: w, height: h } = panel.card
			const key = `${x},${y},${w},${h}`
			if (key !== lastPanel && !scene.peek) hooks.publish()
			lastPanel = key
		}
	}
	const layout = () => {
		if (hooks.closing()) return
		const scene = read()
		stack(scene)
		place(scene, true)
	}
	return {
		layout,
		slide: () => place(read(), false),
		geometry: (width: number, height: number) => geometry(read(), width, height),
		showTabs: () => {
			const { shown } = read()
			const before = presented
			presented = shown
			for (const tab of before) if (tab.view && !shown.includes(tab)) hooks.hide(tab)
			for (const tab of shown) hooks.show(tab)
			layout()
		},
		/** A stale capture must never detach a reselected tab, even if it has been hidden a second time. */
		capture: (view: View) => {
			const token = Symbol()
			capturing.set(view, token)
			return () => {
				if (capturing.get(view) !== token) return
				capturing.delete(view)
				if (!hooks.closing()) window.removeView(view)
			}
		},
		detach: (view: View) => {
			presented = presented.filter((tab) => tab.view !== null && tab.view !== view)
			capturing.delete(view)
			if (!hooks.closing()) window.removeView(view)
		},
	}
}
