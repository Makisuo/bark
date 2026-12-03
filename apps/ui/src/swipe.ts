/**
 * The two-finger swipe between profiles, as a state machine over the trackpad's wheel events. Pure, so
 * it is tested with event streams shaped like a real trackpad's (`swipe.test.ts`); `App.ts` feeds it the
 * events and draws what it says.
 *
 * Chromium tells a page nothing of the fingers: no touch down, no lift, and the momentum that follows a
 * lift arrives as more wheel events. So the lift is read from the deltas themselves: while the fingers
 * move they come in uneven, and once they let go macOS sends a smooth, steadily shrinking tail. A few
 * shrinking deltas in a row end the gesture there and then, as Arc's swipe does when the fingers lift,
 * instead of after the tail has run out a second later. Where it lands is decided as iOS decides where a
 * scroll view comes to rest: by projecting the velocity at the lift forward, so a short flick goes over
 * and a long, slow drag that stops short does not. The rest of the tail is swallowed.
 */
import { Match } from "effect"

/** A wheel event, as much of it as the swipe reads: its deltas and when it came, in milliseconds. */
export interface WheelSample {
	readonly dx: number
	readonly dy: number
	readonly at: number
}

/** Where the profiles stand: which one is on screen, how many there are, and the sidebar's width. */
export interface SwipeContext {
	readonly index: number
	readonly count: number
	readonly width: number
}

export type SwipeState =
	| { readonly _tag: "Idle" }
	| {
			readonly _tag: "Tracking"
			/** How far the panes have been dragged, in pixels: negative towards the next profile. */
			readonly offset: number
			/** The fingers' velocity, in pixels per millisecond, smoothed over the last few events. */
			readonly velocity: number
			readonly lastAt: number
			readonly lastDx: number
			/** How many deltas in a row have each been smaller than the one before. */
			readonly shrinking: number
	  }
	/** The swipe has landed; the rest of its momentum is swallowed until the wheel goes quiet. */
	| { readonly _tag: "Settling" }

export const IDLE: SwipeState = { _tag: "Idle" }

/** What a step tells the view to do. */
export type SwipeOutcome =
	/** The event is not the swipe's: leave it to scroll the tabs. */
	| { readonly _tag: "Ignore" }
	/** The event is the swipe's, and changes nothing on screen. */
	| { readonly _tag: "Swallow" }
	/** The panes follow the fingers to `offset`. */
	| { readonly _tag: "Follow"; readonly offset: number }
	/**
	 * The swipe ends on profile `index`: the one it started on when it springs back. `velocity` is the
	 * fingers' at the lift, in pixels per millisecond, so the panes carry on at the speed they were going.
	 */
	| { readonly _tag: "Land"; readonly index: number; readonly velocity: number }

export interface SwipeStep {
	readonly state: SwipeState
	readonly outcome: SwipeOutcome
}

/** How far a released swipe coasts per pixel-per-millisecond of velocity, as iOS's fast deceleration. */
const SWIPE_PROJECTION_MS = 99
/** Deltas shrinking this many times in a row are momentum: the fingers have lifted. */
const SWIPE_LIFT_RUN = 4
/** A delta at most this share of the one before counts as shrinking; macOS's tail shrinks by 3–10%. */
const SHRINK_RATIO = 0.985
/** The wheel going quiet this long ends a gesture, and the swallowing of its tail. */
export const SWIPE_QUIET_MS = 90
/** A trackpad reports about every 8ms: events closer than that are not a faster swipe. */
const MIN_INTERVAL_MS = 8
/** How far past the first or last profile the panes give, as a share of the sidebar's width. */
const RUBBER_BAND = 0.18

/** Which way a drag of `offset` goes: towards the next profile (1) or the previous one (-1). */
const directionOf = (offset: number) => (offset < 0 ? 1 : -1)

/** The profile the panes come to rest on when the fingers lift at `offset` with `velocity`. */
const landingIndex = (offset: number, velocity: number, { index, count, width }: SwipeContext) => {
	const projected = offset + velocity * SWIPE_PROJECTION_MS
	const target = index + directionOf(projected)
	const over = Math.abs(projected) > width / 2 && target >= 0 && target < count
	return over ? target : index
}

/** Where the panes are drawn for a drag of `offset`: with the fingers, and with a rubber band past the ends. */
export const shownOffset = (offset: number, { index, count, width }: SwipeContext) => {
	const pastEnd = (offset > 0 && index === 0) || (offset < 0 && index === count - 1)
	if (!pastEnd) return Math.max(-width, Math.min(width, offset))
	const limit = width * RUBBER_BAND
	return (Math.sign(offset) * limit * Math.abs(offset)) / (Math.abs(offset) + limit)
}

const land = (index: number, velocity: number): SwipeStep => ({
	state: { _tag: "Settling" },
	outcome: { _tag: "Land", index, velocity },
})

/** One wheel event. */
export const wheel = (state: SwipeState, sample: WheelSample, context: SwipeContext): SwipeStep => {
	const horizontal = Math.abs(sample.dx) > Math.abs(sample.dy)
	return Match.valueTags(state, {
		Settling: (settling): SwipeStep => ({
			state: settling,
			outcome: horizontal ? { _tag: "Swallow" } : { _tag: "Ignore" },
		}),
		Idle: (idle): SwipeStep => {
			if (!horizontal || context.count < 2) return { state: idle, outcome: { _tag: "Ignore" } }
			const offset = -sample.dx
			return {
				state: {
					_tag: "Tracking",
					offset,
					velocity: offset / 16,
					lastAt: sample.at,
					lastDx: sample.dx,
					shrinking: 0,
				},
				outcome: { _tag: "Follow", offset },
			}
		},
		Tracking: (tracking): SwipeStep => {
			const elapsed = Math.max(MIN_INTERVAL_MS, sample.at - tracking.lastAt)
			const offset = tracking.offset - sample.dx
			const velocity = tracking.velocity * 0.5 + (-sample.dx / elapsed) * 0.5
			const shrank =
				Math.sign(sample.dx) === Math.sign(tracking.lastDx) &&
				Math.abs(sample.dx) <= Math.abs(tracking.lastDx) * SHRINK_RATIO &&
				Math.abs(tracking.lastDx) > 0
			const shrinking = shrank ? tracking.shrinking + 1 : 0
			// Dragged a whole pane over: it lands now.
			const neighbour = context.index + directionOf(offset)
			if (Math.abs(offset) >= context.width && neighbour >= 0 && neighbour < context.count)
				return land(neighbour, velocity)
			if (shrinking >= SWIPE_LIFT_RUN) return land(landingIndex(offset, velocity, context), velocity)
			return {
				state: {
					_tag: "Tracking",
					offset,
					velocity,
					lastAt: sample.at,
					lastDx: sample.dx,
					shrinking,
				},
				outcome: { _tag: "Follow", offset },
			}
		},
	})
}

/**
 * The wheel went quiet for `SWIPE_QUIET_MS`. Fingers that stop and lift without momentum land where
 * they are, their velocity spent; a swallowed tail is over, and the next swipe can start.
 */
export const quiet = (state: SwipeState, context: SwipeContext): SwipeStep =>
	state._tag === "Tracking"
		? {
				state: IDLE,
				outcome: { _tag: "Land", index: landingIndex(state.offset, 0, context), velocity: 0 },
			}
		: { state: IDLE, outcome: { _tag: "Swallow" } }
