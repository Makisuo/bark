/**
 * Going to the next or previous profile (Arc's spaces) other than by the trackpad's swipe (`swipe.ts`): a mouse
 * wheel turned sideways, or with Shift, and a dragged tab held at the sidebar's side edge. Pure, with the time
 * passed in, so both are tested without a clock. The numbers are Arc's, as Cra measured them
 * (docs/arc-reverse-engineering.md in Cra, "Shift + wheel switches spaces").
 */
import { Match } from "effect"

/** The points Rune moves for one line of a notched wheel on macOS (`LINE_POINTS`). */
export const WHEEL_LINE_POINTS = 40

/** More than this many lines, added up, go to the next or previous profile: one slow notch does nothing. */
const WHEEL_DISTANCE = 1

/** A longer gap than this between wheel events forgets what had added up. */
const WHEEL_PAUSE_MS = 50

/** After the wheel goes to another profile it does nothing for this long. */
const WHEEL_COOLDOWN_MS = 250

/** What the wheel has added up, and when it last moved and last went to another profile. */
export interface WheelSpaces {
	readonly lines: number
	readonly lastAt: number
	readonly firedAt: number
}

export const WHEEL_IDLE: WheelSpaces = {
	lines: 0,
	lastAt: Number.NEGATIVE_INFINITY,
	firedAt: Number.NEGATIVE_INFINITY,
}

/**
 * One wheel event of `lines` at `at` milliseconds: the step it makes, 1 toward the next profile, -1 toward the
 * previous one or 0 for none, and what is added up after it. As in Arc, events in the cooldown count for
 * nothing, quick ones add up, and past `WHEEL_DISTANCE` lines the profile changes once. A positive delta goes
 * to the next profile, as the trackpad's swipe does.
 */
export const wheelStep = (
	state: WheelSpaces,
	lines: number,
	at: number,
): { readonly state: WheelSpaces; readonly step: -1 | 0 | 1 } => {
	if (lines === 0 || at - state.firedAt <= WHEEL_COOLDOWN_MS) return { state, step: 0 }
	const total = (at - state.lastAt > WHEEL_PAUSE_MS ? 0 : state.lines) + lines
	if (Math.abs(total) <= WHEEL_DISTANCE) return { state: { ...state, lines: total, lastAt: at }, step: 0 }
	return { state: { lines: 0, lastAt: at, firedAt: at }, step: total > 0 ? 1 : -1 }
}

/** The profile `step` leads to from `index` of `count`: none past either end, as the swipe stops there too. */
export const steppedIndex = (index: number, count: number, step: number): number | null => {
	const next = index + step
	return step === 0 || index < 0 || next < 0 || next >= count ? null : next
}

/** Which side edge of the sidebar a dragged tab is held at: toward the previous profile, or the next. */
export type SidebarEdge = "Previous" | "Next"

/**
 * How long a dragged tab stays at the sidebar's side edge before the profile beside it comes in, and again for
 * each one after that while it stays (Cra's `SidebarEdgeDrag.delay`, the space icon's wait).
 */
export const EDGE_HOLD_MS = 500

/** The step a held edge makes. */
export const edgeStep = (edge: SidebarEdge): -1 | 1 =>
	Match.value(edge).pipe(
		Match.when("Previous", () => -1 as const),
		Match.when("Next", () => 1 as const),
		Match.exhaustive,
	)
