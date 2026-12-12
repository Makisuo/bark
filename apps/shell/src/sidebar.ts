/** The sidebar's temporary state. Only docking reserves space for the page. */
import type { HostWindow } from "@bark/engine"
import { CONTENT_INSET, SIDEBAR_ANIMATION_MS, SIDEBAR_EASING } from "@bark/protocol"
import { Effect } from "effect"
import { type Size, cubicBezier, tabBounds } from "./layout.ts"
import type { LayoutPrefs } from "./layout-prefs.ts"

const dockEasing = cubicBezier(...SIDEBAR_EASING)
interface SidebarOptions {
	readonly window: Pick<HostWindow, "contentSize" | "setWindowButtons">
	readonly drawnButtons: boolean
	readonly prefs: () => LayoutPrefs
	readonly tearingDown: () => boolean
	readonly placeTabs: (size: Size) => void
}

export const makeSidebar = Effect.fnUntraced(function* (options: SidebarOptions) {
	const { window, prefs, tearingDown } = options
	let resizing = false
	let size = window.contentSize()
	const target = () => (prefs().sidebarVisible ? prefs().sidebarWidth : CONTENT_INSET)
	let space = target()
	const pageBounds = (area: Size) => tabBounds(area, prefs(), space)

	const place = (area = size) => {
		size = area
		const { addressBar, sidebarVisible, sidebarSide, sidebarWidth } = prefs()
		const right = sidebarVisible && sidebarSide === "Right"
		window.setWindowButtons(
			!options.drawnButtons && (sidebarVisible || addressBar !== "Sidebar"),
			right ? size.width - sidebarWidth : 0,
			right && resizing,
		)
	}

	// Reverse from the current space on a second shortcut. Skip frames with identical native bounds.
	let animation: ReturnType<typeof setInterval> | undefined
	const stop = () => {
		if (animation !== undefined) clearInterval(animation)
		animation = undefined
	}
	yield* Effect.addFinalizer(() => Effect.sync(stop))
	const animateDock = () => {
		stop()
		const from = space
		const to = target()
		const start = performance.now()
		animation = setInterval(() => {
			if (tearingDown()) return stop()
			const progress = Math.min(1, (performance.now() - start) / SIDEBAR_ANIMATION_MS)
			const previous = Math.round(space)
			space = from + (to - from) * dockEasing(progress)
			if (Math.round(space) !== previous) options.placeTabs(size)
			if (progress < 1) return
			stop()
		}, 1000 / 120)
	}

	const toggled = () => {
		resizing = false
		place()
		animateDock()
	}
	const resized = () => {
		const interrupted = animation !== undefined
		stop()
		space = target()
		return interrupted
	}

	return {
		pageBounds,
		place,
		toggled,
		resized,
		beginResize: () => {
			resizing = true
			return resized()
		},
		endResize: () => {
			resizing = false
			place()
		},
		close: stop,
	}
})
