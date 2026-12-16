import type { LayoutPrefs } from "@bark/browser-state/layout-prefs"
import type { Desktop } from "@bark/engine/desktop"
import { CONTENT_INSET, SIDEBAR_ANIMATION_MS, SIDEBAR_EASING } from "@bark/protocol"
import { Effect } from "effect"
import { cubicBezier } from "./layout.ts"
import { makeTimer } from "./timers.ts"

const ease = cubicBezier(...SIDEBAR_EASING)

interface Options {
	readonly prefs: () => LayoutPrefs
	readonly desktop: Pick<Desktop["Service"], "prefersReducedMotion" | "animateSidebar">
	readonly heldOpen: () => boolean
	readonly closing: () => boolean
	readonly publish: () => void
	readonly slide: () => void
}

/** The page reserves space only when docked. A hover slide changes just the exposed strip. */
export const makeSidebar = Effect.fnUntraced(function* (options: Options) {
	const { prefs, desktop } = options
	const timer = yield* makeTimer
	let inside = false
	let floating = false
	let cancel: (() => void) | undefined
	const shown = () => prefs().sidebarVisible || floating
	const reserved = () => (prefs().sidebarVisible ? prefs().sidebarWidth : CONTENT_INSET)
	let space = reserved()
	let exposed = space
	const stop = () => {
		cancel?.()
		cancel = undefined
	}
	yield* Effect.addFinalizer(() => Effect.sync(stop))
	const animate = () => {
		stop()
		const from = space
		const start = exposed
		const to = reserved()
		const end = shown() ? prefs().sidebarWidth : CONTENT_INSET
		const move = (progress: number) => {
			if (options.closing()) {
				stop()
				return exposed
			}
			const t = ease(progress)
			const nextSpace = from + (to - from) * t
			const nextExposed = start + (end - start) * t
			const changed =
				Math.round(space) !== Math.round(nextSpace) || Math.round(exposed) !== Math.round(nextExposed)
			space = nextSpace
			exposed = nextExposed
			if (changed) options.slide()
			if (progress === 1) stop()
			return exposed
		}
		if (!desktop.animateSidebar || desktop.prefersReducedMotion() || (from === to && start === end)) {
			move(1)
			return
		}
		cancel = desktop.animateSidebar(SIDEBAR_ANIMATION_MS, move)
	}
	const float = (open: boolean) => {
		if (options.closing() || floating === open) return
		floating = open
		animate()
		options.publish()
	}
	const dismiss = () => {
		if (!floating || inside) return
		if (options.heldOpen()) return timer.cancel()
		timer.startIfIdle(
			120,
			Effect.sync(() => {
				if (!inside && !options.heldOpen()) float(false)
			}),
		)
	}
	const hover = (over: boolean) => {
		inside = over
		timer.cancel()
		const { sidebarVisible, sidebarAutoHide, sidebarDelay } = prefs()
		if (sidebarVisible || !sidebarAutoHide) return
		if (!over) return dismiss()
		if (floating) return
		if (sidebarDelay === 0) float(true)
		else
			timer.restart(
				sidebarDelay,
				Effect.sync(() => float(true)),
			)
	}
	const resize = () => {
		stop()
		space = reserved()
		exposed = shown() ? prefs().sidebarWidth : CONTENT_INSET
	}
	return {
		shown,
		floating: () => floating,
		frame: () => ({ space: Math.round(space), exposed: Math.round(exposed), side: prefs().sidebarSide }),
		hover,
		dismiss,
		resize,
		toggle: () => {
			timer.cancel()
			floating = !prefs().sidebarVisible && prefs().sidebarAutoHide && inside
			animate()
		},
		reset: () => {
			inside = false
			timer.cancel()
			if (floating) options.publish()
			floating = false
			resize()
		},
		blur: () => {
			inside = false
			timer.cancel()
			if (!options.heldOpen()) float(false)
		},
		delayChanged: () => hover(inside),
		close: () => {
			timer.cancel()
			stop()
		},
	}
})
