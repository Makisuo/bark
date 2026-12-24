import type { HostWindow, View } from "@bark/engine"
import {
	type TabId,
	type Overlay,
	type Split,
	CONTENT_INSET,
	pageTopOf,
	roomForDrop,
	type AddressBarPlace,
	type LinkPreview,
} from "@bark/protocol"
import { Match } from "effect"
import type { OpenTab } from "./browser-model.ts"
import {
	findBounds,
	PAGE_RADIUS,
	linkPreviewBounds,
	peekBounds,
	sidePanelBounds,
	splitBounds,
	squareTop,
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
	readonly overlayFits: "Window" | "FindBar" | "Toast" | "LinkPreview"
	/** The link preview the overlay's view is fitted around while it `overlayFits` it, read as it is placed. */
	readonly linkPreview: () => LinkPreview | null
	readonly splitDrop: Extract<Overlay, { _tag: "SplitDrop" }> | undefined
	readonly findTab: TabId | null
	readonly cornerToast: boolean
	readonly left: number
	readonly addressBar: AddressBarPlace
	/** Windows' caption buttons are over the window's top right (`WindowButtons`). */
	readonly caption: boolean
	/** The page fills the full screen, square (`squarePage`). */
	readonly square: boolean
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
		const top = squareTop(pageTopOf(scene.addressBar, scene.caption), scene.square)
		const area = tabBounds(width, height, scene.left, top, scene.square ? 0 : CONTENT_INSET)
		const panel = sidePanelBounds(area, scene.addressBar === "TopBar" ? CONTENT_INSET : top)
		const page = scene.sidePanel ? panel.tabs : area
		return { page, panel }
	}
	const place = (scene: Scene, whole: boolean) => {
		const { width, height } = window.contentSize()
		const { page, panel } = geometry(scene, width, height)
		// Preview the real pages in their eventual panes. The overlay and the drag hit target
		// stay full size, and the profile is untouched until release.
		const room = scene.splitDrop && roomForDrop(scene.split, scene.splitDrop.tab, scene.splitDrop.target)
		const panes = room
			? splitBounds(page, room.sizes, room.orientation).filter((_, i) => i !== room.index)
			: scene.split
				? splitBounds(page, scene.split.sizes, scene.split.orientation)
				: [page]
		const pane = (id: TabId | null) => panes[scene.shown.findIndex((tab) => tab.id === id)] ?? page
		const frame = { x: 0, y: 0, width, height }
		if (whole) {
			ui.setBounds(frame)
			overlay.setBounds(
				Match.value(scene.overlayFits).pipe(
					Match.when("FindBar", () => findBounds(pane(scene.findTab ?? scene.active))),
					Match.when("Toast", () =>
						scene.cornerToast ? zoomToastBounds(pane(scene.active)) : toastBounds(page),
					),
					Match.when("LinkPreview", () => {
						const preview = scene.linkPreview()
						return preview === null ? frame : linkPreviewBounds(preview)
					}),
					Match.when("Window", () => (scene.splitDrop ? page : frame)),
					Match.exhaustive,
				),
			)
		}
		// A driven page must fit inside the first pane, out of the split's gaps.
		for (const tab of scene.driving) if (!scene.shown.includes(tab)) tab.view?.setBounds(panes[0] ?? page)
		for (const tab of scene.shown) {
			// Square in full screen, its own or the window's with the sidebar hidden (`squarePage`).
			if (whole)
				tab.view?.setBorderRadius(scene.square || tab.id === scene.fullScreen ? 0 : PAGE_RADIUS)
			tab.view?.setBounds(tab.id === scene.fullScreen ? frame : pane(tab.id))
			tab.view?.setVisible(tab.problem === null)
		}
		if (scene.peek) {
			scene.peek.setBounds(peekBounds(page).page)
			hooks.publish()
		}
		if (scene.sidePanel) {
			scene.sidePanel.setBounds(panel.page)
			scene.sidePanel.setVisible(scene.fullScreen === null)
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
