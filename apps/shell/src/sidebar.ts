/** The sidebar's temporary state. Only docking reserves space for the page. */
import type { HostWindow, View } from "@bark/engine"
import {
	CONTENT_INSET,
	SIDEBAR_ANIMATION_MS,
	SIDEBAR_EASING,
	SIDEBAR_MIN_WIDTH,
	type ShellCommand,
} from "@bark/protocol"
import { Effect } from "effect"
import { type Size, cubicBezier, sidebarBounds, tabBounds } from "./layout.ts"
import type { LayoutPrefs } from "./layout-prefs.ts"
import { makeTimer } from "./timers.ts"

const dockEasing = cubicBezier(...SIDEBAR_EASING)
// The native inset and the title bar's traffic-light slot, also used by the macOS sharing indicator.
const BUTTON_SPACE = 18 + 70

// Start while Chromium is still drawing at the input frame rate on video pages.
const DISMISS_MS = 120
// A hidden renderer or interrupted CSS transition may never report its last frame.
const SLIDE_DEADLINE_MS = SIDEBAR_ANIMATION_MS + 250

interface SidebarOptions {
	readonly window: Pick<HostWindow, "contentSize" | "setWindowButtons" | "pointerInside">
	readonly drawnButtons: boolean
	readonly prefs: () => LayoutPrefs
	readonly panel: () => Pick<View, "setBounds"> | undefined
	readonly heldOpen: () => boolean
	readonly tearingDown: () => boolean
	readonly publish: () => void
	readonly placeTabs: (size: Size) => void
}

export const makeSidebar = Effect.fnUntraced(function* (options: SidebarOptions) {
	const { window, prefs, panel, tearingDown } = options
	const hoverTimer = yield* makeTimer
	const slideDeadline = yield* makeTimer
	let inside = false
	let resizing = false
	// While docking from hover, keep painting the exposed corners until the page arrives.
	let cover: "None" | "Floating" | "Docking" = "None"
	// During a slide, only the distance outside the window matters, on either side.
	let hiddenWidth: number | null = null
	let size = window.contentSize()
	const floating = () => cover === "Floating"
	const shown = () => prefs().sidebarVisible || floating()
	const expanded = () => shown() || hiddenWidth !== null
	const target = () => (prefs().sidebarVisible ? prefs().sidebarWidth : CONTENT_INSET)
	let space = target()
	const pageBounds = (area: Size) => tabBounds(area, prefs(), space)

	const pointerInside = () =>
		inside || window.pointerInside?.(sidebarBounds(size, prefs(), "Docked")) === true
	// The closing sheet still paints both corners. Shrinking it early also shifts right-side controls.
	const viewBounds = () => {
		const docked = prefs().sidebarVisible && cover !== "Docking"
		return sidebarBounds(size, prefs(), !expanded() ? "Parked" : docked ? "Docked" : "Overlay")
	}
	const placeButtons = () => {
		const { addressBar, sidebarVisible, sidebarSide, sidebarWidth } = prefs()
		const inPanel = addressBar === "Sidebar"
		const onSidebar = inPanel ? expanded() : sidebarVisible
		const right = onSidebar && sidebarSide === "Right"
		// AppKit moves the sharing indicator with the buttons. On the left keep them anchored
		// until the navigation row fits. On the right they can follow the sheet's leading edge.
		const exposed = inPanel && hiddenWidth !== null ? sidebarWidth - hiddenWidth : sidebarWidth
		const fits = exposed >= (right ? BUTTON_SPACE : SIDEBAR_MIN_WIDTH)
		window.setWindowButtons(
			!options.drawnButtons && (!inPanel || (onSidebar && fits)),
			right && fits ? size.width - exposed : 0,
			right && ((inPanel && hiddenWidth !== null) || resizing),
		)
	}
	const place = (area = size) => {
		const widthChanged = area.width !== size.width
		size = area
		panel()?.setBounds(viewBounds())
		placeButtons()
		return widthChanged
	}

	// CSS slides the sheet within a stationary view. Only the native controls follow it frame by frame.
	const finishSlide = () => {
		if (hiddenWidth === null || tearingDown()) return
		slideDeadline.cancel()
		hiddenWidth = null
		if (shown()) placeButtons()
		else place()
	}
	const startSlide = () => {
		hiddenWidth ??= shown() ? prefs().sidebarWidth : 0
		slideDeadline.restart(SLIDE_DEADLINE_MS, Effect.sync(finishSlide))
		place()
	}
	const slide = (offset: number, finished: boolean) => {
		if (hiddenWidth === null || tearingDown()) return
		if (finished) {
			if ((offset === 0) === shown()) finishSlide()
			return
		}
		const next = Math.min(Math.abs(offset), prefs().sidebarWidth)
		if (hiddenWidth === next) return
		hiddenWidth = next
		placeButtons()
	}

	const float = (open: boolean) => {
		if (tearingDown() || floating() === open) return
		cover = open ? "Floating" : "None"
		startSlide()
		options.publish()
	}
	const dismiss = () => {
		if (!floating() || inside) return
		if (options.heldOpen()) return hoverTimer.cancel()
		hoverTimer.startIfIdle(
			DISMISS_MS,
			Effect.sync(() => {
				if (tearingDown() || !floating() || options.heldOpen()) return
				// AppKit takes mouse events over the traffic lights. Recheck until the pointer leaves.
				if (pointerInside()) return dismiss()
				float(false)
			}),
		)
	}
	const hover = (over: boolean) => {
		if (!panel()) return
		inside = over
		if (prefs().sidebarVisible) return
		hoverTimer.cancel()
		if (!over) return dismiss()
		if (floating()) return
		const delay = prefs().sidebarDelay
		if (delay === 0) float(true)
		else
			hoverTimer.restart(
				delay,
				Effect.sync(() => float(true)),
			)
	}
	const blur = () => {
		inside = false
		hoverTimer.cancel()
		if (!options.heldOpen()) float(false)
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
			if (cover === "Docking") {
				cover = "None"
				place()
			}
		}, 1000 / 120)
	}

	/** Called after the saved visibility flips. Keep the same sheet when the pointer is over it. */
	const toggled = () => {
		hoverTimer.cancel()
		resizing = false
		const pinned = prefs().sidebarVisible
		const separate = panel() !== undefined
		const keep = separate && (pinned ? floating() : pointerInside())
		cover = keep ? (pinned ? "Docking" : "Floating") : "None"
		if (separate && !keep) startSlide()
		else place()
		animateDock()
	}
	const reset = () => {
		const wasFloating = floating()
		inside = false
		resizing = false
		hoverTimer.cancel()
		slideDeadline.cancel()
		cover = "None"
		hiddenWidth = null
		if (wasFloating && !tearingDown()) options.publish()
	}
	const resized = () => {
		const interrupted = animation !== undefined
		stop()
		space = target()
		if (cover === "Docking") cover = "None"
		return interrupted
	}

	/** Menus are measured in panel coordinates, but drawn in the window's overlay. */
	const toWindow = (command: ShellCommand): ShellCommand => {
		if ("x" in command) {
			const { x, y } = viewBounds()
			return { ...command, x: command.x + x, y: command.y + y }
		}
		if ("anchor" in command && command.anchor) {
			const { x, y } = viewBounds()
			const anchor = command.anchor
			return { ...command, anchor: { ...anchor, x: anchor.x + x, y: anchor.y + y } }
		}
		return command
	}

	return {
		floating,
		shown,
		pageBounds,
		place,
		slide,
		hover,
		blur,
		dismiss,
		toggled,
		reset,
		resized,
		toWindow,
		beginResize: () => {
			resizing = true
			return resized()
		},
		endResize: () => {
			resizing = false
			placeButtons()
		},
		delayChanged: () => {
			if (inside) hover(true)
		},
		close: () => {
			reset()
			stop()
		},
	}
})
