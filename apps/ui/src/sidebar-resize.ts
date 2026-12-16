/**
 * One drag of the sidebar's edge, as Arc 1.17x runs it (measured by Cra on an offline Arc, issue #287):
 *
 * - The width is the start width plus the drag, rounded, so the edge stays under the pointer, held within
 *   164–500.
 * - Under 82 the sidebar hides there and then. Dragged back over 82 while still held, it comes back at 164.
 * - It snaps to 228, the width where four 47 wide Favorites fit. A drag that starts wider than 228 snaps as
 *   soon as it comes within 14; one that starts narrower snaps once it reaches 228. A drag at 50 a second
 *   or faster goes by without snapping. Arc lets go 14 past it either way; Bark holds on to 20, so a
 *   pointer wobbling at the edge of the snap does not jump 13 points and tick each time.
 */
import { Schema } from "effect"
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, SIDEBAR_SNAP_WIDTH } from "@bark/protocol"

const HIDE_BELOW = 82
const SNAP_REACH = 14
/** How far past 228 a snapped drag goes before it lets go. */
const SNAP_RELEASE = 20
/** Points a second: a drag this fast or faster does not snap. */
const SNAP_MAX_SPEED = 50
/**
 * The least time a speed is measured over, a frame at 120 Hz: readings a frame takes together come
 * microseconds apart, which would make the slowest drag look fast, and a fast pointer's readings each move
 * the edge so little that the quickest drag would look slow.
 */
const SPEED_WINDOW_MS = 8

export const SidebarResize = Schema.Struct({
	/** The width when the drag began, which a drag that hides the sidebar keeps. */
	start: Schema.Finite,
	canSnap: Schema.Boolean,
	/** Whether the width is held at 228, which plays a haptic tick as it takes hold. */
	snapped: Schema.Boolean,
	/** Whether the drag has hidden the sidebar. */
	hidden: Schema.Boolean,
	proposed: Schema.Finite,
	/** The last drag reading. */
	translation: Schema.Finite,
	/**
	 * The reading the speed is next measured from and when it came (the press, at first), in milliseconds,
	 * and the speed last measured, in points a second: null until a reading comes a window after the press.
	 */
	sampleTranslation: Schema.Finite,
	sampleAt: Schema.Finite,
	speed: Schema.NullOr(Schema.Finite),
})
export type SidebarResize = typeof SidebarResize.Type

/** What the sidebar is after a step of the drag: so wide, or hidden. */
export type ResizeOutcome = { readonly _tag: "Width"; readonly width: number } | { readonly _tag: "Hidden" }

/** A drag from a sidebar `width` wide, pressed at `at` milliseconds. */
export const startResize = (width: number, at: number): SidebarResize => ({
	start: width,
	canSnap: width >= SIDEBAR_SNAP_WIDTH,
	// Already at 228, it is held there without a tick of its own.
	snapped: width === SIDEBAR_SNAP_WIDTH,
	hidden: false,
	proposed: width,
	translation: 0,
	sampleTranslation: 0,
	sampleAt: at,
	speed: null,
})

/**
 * The drag `translation` points from where it started (+ wider), read at `at` milliseconds. The speed is
 * measured over at least `SPEED_WINDOW_MS`, and a drag not yet measured counts as too quick to snap.
 */
export const stepResize = (
	resize: SidebarResize,
	translation: number,
	at: number,
): { readonly resize: SidebarResize; readonly outcome: ResizeOutcome } => {
	// A reading that did not move the edge (the pointer went only up or down) changes nothing.
	if (translation === resize.translation)
		return {
			resize,
			outcome: resize.hidden
				? { _tag: "Hidden" }
				: {
						_tag: "Width",
						width: resize.snapped
							? SIDEBAR_SNAP_WIDTH
							: Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, resize.proposed)),
					},
		}
	const elapsed = at - resize.sampleAt
	const sample =
		elapsed >= SPEED_WINDOW_MS
			? {
					sampleTranslation: translation,
					sampleAt: at,
					speed: Math.abs(translation - resize.sampleTranslation) / (elapsed / 1000),
				}
			: {}
	const proposed = Math.round(resize.start + translation)
	const moved = { ...resize, ...sample, proposed, translation }
	// Within a window the last speed stands, unless the edge has gone further since its start than that
	// speed would take it over a whole window: a flick on the heels of a slow reading is quick.
	const speed = Math.max(
		moved.speed ?? Infinity,
		elapsed < SPEED_WINDOW_MS
			? Math.abs(translation - resize.sampleTranslation) / (SPEED_WINDOW_MS / 1000)
			: 0,
	)
	if (proposed < HIDE_BELOW)
		return { resize: { ...moved, snapped: false, hidden: true }, outcome: { _tag: "Hidden" } }
	// Reaching the snap width from the narrow side arms the snap.
	const crossed =
		resize.proposed < SIDEBAR_SNAP_WIDTH !== proposed < SIDEBAR_SNAP_WIDTH ||
		proposed === SIDEBAR_SNAP_WIDTH
	const canSnap = resize.canSnap || crossed
	const off = Math.abs(proposed - SIDEBAR_SNAP_WIDTH)
	const snapped =
		(resize.snapped && off <= SNAP_RELEASE) || (off < SNAP_REACH && canSnap && speed < SNAP_MAX_SPEED)
	return {
		resize: { ...moved, canSnap, snapped, hidden: false },
		outcome: {
			_tag: "Width",
			width: snapped
				? SIDEBAR_SNAP_WIDTH
				: Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, proposed)),
		},
	}
}
