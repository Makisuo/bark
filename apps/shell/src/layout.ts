import { CONTENT_INSET } from "@bark/protocol"

export interface Bounds {
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
}

/**
 * Where the active tab sits in a window of this content size when its left edge is at `left`: the
 * sidebar's width when it shows, the inset when it is hidden, and in between while it animates.
 */
export const tabBounds = (width: number, height: number, left: number): Bounds => {
	const x = Math.round(left)
	return {
		x,
		y: CONTENT_INSET,
		width: Math.max(0, width - x - CONTENT_INSET),
		height: Math.max(0, height - CONTENT_INSET * 2),
	}
}

/**
 * CSS's `cubic-bezier(x1, y1, x2, y2)` as a function of time in [0, 1], so the shell can move the tab on
 * the same curve as the sidebar's CSS transition. Solves for the curve's parameter by Newton's method,
 * with bisection when the slope is too flat.
 */
export const cubicBezier = (x1: number, y1: number, x2: number, y2: number) => {
	const at = (a: number, b: number, t: number) =>
		3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3
	const slope = (a: number, b: number, t: number) =>
		3 * a * (1 - t) ** 2 + 6 * (b - a) * t * (1 - t) + 3 * (1 - b) * t ** 2
	return (time: number): number => {
		if (time <= 0) return 0
		if (time >= 1) return 1
		let t = time
		for (let i = 0; i < 8; i++) {
			const error = at(x1, x2, t) - time
			if (Math.abs(error) < 1e-6) return at(y1, y2, t)
			const d = slope(x1, x2, t)
			if (Math.abs(d) < 1e-6) break
			t -= error / d
		}
		let low = 0
		let high = 1
		t = time
		for (let i = 0; i < 30; i++) {
			const x = at(x1, x2, t)
			if (Math.abs(x - time) < 1e-6) break
			if (x < time) low = t
			else high = t
			t = (low + high) / 2
		}
		return at(y1, y2, t)
	}
}

/** The sidebar's show and hide curve: quick out of the gate, settling gently, as macOS moves panels. */
export const sidebarEasing = cubicBezier(0.32, 0.72, 0, 1)
