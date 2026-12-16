/**
 * The hidden sidebar out over the page (`@bark/protocol`'s `floating-sidebar.ts` decides when): whether it
 * is out, which the UI draws it by, and its slide, on Arc's spring coming out and Arc's curve going away. At
 * each step of the slide the window hears where the sidebar covers it (`setFloatingSidebar`), so the pages
 * there show the sidebar the UI draws under them, and the UI's Rune view where to draw it
 * (`animateFloatingSidebar`). The page itself doesn't move.
 */
import type { FloatingCover, HostWindow } from "@bark/engine"
import type { DesktopDefinition } from "@bark/engine/desktop"
import {
	FLOATING_HIDE_CURVE,
	FLOATING_HIDE_MS,
	FLOATING_MARGIN,
	FLOATING_RADIUS,
	FLOATING_REVEAL_MS,
	floatingOffset,
	floatingSpringAt,
} from "@bark/protocol"
import { cubicBezier } from "./layout.ts"

const hideEasing = cubicBezier(...FLOATING_HIDE_CURVE)

interface Options {
	readonly window: Pick<HostWindow, "contentSize" | "setFloatingSidebar">
	readonly desktop: Pick<
		DesktopDefinition,
		"prefersReducedMotion" | "animateFloatingSidebar" | "floatsSidebar"
	>
	readonly sidebarWidth: () => number
	/** Whether the sidebar shows beside the page, where nothing floats. */
	readonly docked: () => boolean
	/** Whether a page fills the screen in its own full screen (a video's), which nothing floats over. */
	readonly pageFullScreen: () => boolean
	/** Whether the window is closing, after which nothing moves. */
	readonly closing: () => boolean
	/** Sends the UI the state, which says whether the sidebar floats (`sidebarFloating`). */
	readonly publish: () => void
	/** Pages that lie over the sidebar whole (`FloatingCover.whole`): an extension's popup opened from it. */
	readonly whole: () => FloatingCover["whole"]
}

export const makeFloatingSidebar = (options: Options) => {
	const { window, desktop } = options
	/** Whether it is out, or on its way out or back: what the UI draws it by. */
	let floating = false
	/** Where it is: 0 out of sight past the window's edge, 1 at rest, a little past 1 at the spring's swing. */
	let shown = 0
	/** Where it is going, 1 or 0. */
	let target = 0
	let cancel: (() => void) | undefined

	const stop = () => {
		cancel?.()
		cancel = undefined
	}

	/** Where it covers the window when it is `at`. */
	const cover = (at: number) => {
		const width = options.sidebarWidth()
		const { height } = window.contentSize()
		return {
			x: floatingOffset(width, at),
			y: FLOATING_MARGIN,
			width,
			height: Math.max(0, height - FLOATING_MARGIN * 2),
			radius: FLOATING_RADIUS,
			whole: options.whole(),
		}
	}

	/** Puts it at `at`: the window's cover there, or none once it is out of sight. Returns its left edge. */
	const place = (at: number) => {
		shown = at
		const box = cover(at)
		window.setFloatingSidebar(at <= 0 ? null : box)
		return box.x
	}

	const settled = () => {
		stop()
		if (target === 0 && floating) {
			floating = false
			options.publish()
		}
	}

	const slide = (to: 0 | 1) => {
		stop()
		target = to
		const from = shown
		const duration = to === 1 ? FLOATING_REVEAL_MS : FLOATING_HIDE_MS
		const move = (progress: number) => {
			if (options.closing()) {
				stop()
				return cover(shown).x
			}
			const time = (progress * duration) / 1000
			const at =
				progress >= 1
					? to
					: to === 1
						? from + (1 - from) * floatingSpringAt(time)
						: from * (1 - hideEasing(progress))
			const left = place(at)
			if (progress >= 1) settled()
			return left
		}
		if (desktop.animateFloatingSidebar === undefined) {
			move(1)
			return
		}
		if (desktop.prefersReducedMotion()) {
			// At once, but through the clock's line all the same, so what draws it hears where it is: the clock
			// steps it as it starts, and is then done with.
			desktop.animateFloatingSidebar(0, () => move(1))()
			return
		}
		cancel = desktop.animateFloatingSidebar(duration, move)
	}

	return {
		floating: () => floating,
		/** Brings it out over the page, from wherever it is: out of sight, or on its way back. */
		show: () => {
			if (
				!desktop.floatsSidebar ||
				options.closing() ||
				options.docked() ||
				options.pageFullScreen() ||
				(floating && target === 1)
			)
				return
			if (!floating) {
				floating = true
				options.publish()
			}
			slide(1)
		},
		/** Sends it away, from wherever it is. */
		hide: () => {
			if (!floating || target === 0) return
			slide(0)
		},
		/**
		 * The sidebar is shown beside the page (⌘S), or a page took the screen: nothing floats any more, at
		 * once. Whoever calls it tells the UI.
		 */
		dock: () => {
			stop()
			target = 0
			shown = 0
			window.setFloatingSidebar(null)
			floating = false
		},
		/** The window or the sidebar changed size: its cover follows, where it is. */
		resized: () => {
			if (floating && cancel === undefined) place(shown)
		},
		close: stop,
	}
}
