/**
 * When a video floats into Picture in Picture on its own, as Arc does it. Pure, so
 * it is tested without a window server; `browser.ts` asks the window (`HostWindow.sight`) and acts.
 *
 * - Leaving Bark sends a playing video to Picture in Picture only once its window is out of sight: other
 *   apps' windows cover all of it but strips narrower than `SLIVER`, or it is off screen (minimized, on
 *   another desktop). Clicking the Finder on a second display, a small window over Bark, ⌘F's find bar or
 *   Notification Centre leave it in sight. Hiding Bark (⌘H) is not leaving it.
 * - Leaving a tab for another floats its video; switching profile, Arc's spaces, does not.
 * - One Picture in Picture window at a time, whichever engine plays it.
 */
import type { EngineName, WindowInFront, WindowSight } from "@bark/engine"
import { Match } from "effect"

interface Rect {
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
}

/**
 * Strips of the window narrower than this, in points, are not in sight: a window's shadow, a rounding of its
 * frame, or the few points a tiling window manager leaves of Bark past the app in front. Nothing a video is
 * watched through. The same width decides how much of a window must be
 * on a display to count.
 */
export const SLIVER = 12

/**
 * Windows from the Dock's layer up (the Dock at 20, Notification Centre at 21, the menu bar at 24 and 25,
 * menus and overlays, full-display HUDs at 1000) cover nothing: the window server lists most of them opaque
 * over a whole display, though they draw almost nothing there. Apps' windows, normal (0),
 * floating (3) or modal (8), are on lower layers and do cover.
 */
const OVERLAY_LAYER = 20

/** Whether the window in front hides what is under it: another app's window, drawn, below the overlays. */
const covers = (window: WindowInFront) =>
	!window.own && window.alpha > 0 && window.layer < OVERLAY_LAYER && window.owner !== "Dock"

const right = (rect: Rect) => rect.x + rect.width
const bottom = (rect: Rect) => rect.y + rect.height

const wide = (rect: Rect) => rect.width >= SLIVER && rect.height >= SLIVER

const intersection = (a: Rect, b: Rect): Rect | null => {
	const x = Math.max(a.x, b.x)
	const y = Math.max(a.y, b.y)
	const width = Math.min(right(a), right(b)) - x
	const height = Math.min(bottom(a), bottom(b)) - y
	return width > 0 && height > 0 ? { x, y, width, height } : null
}

/** What is left of `rect` with `cut` taken out: up to four rectangles, without slivers. */
const subtract = (rect: Rect, cut: Rect): ReadonlyArray<Rect> => {
	const inside = intersection(rect, cut)
	if (inside === null) return [rect]
	return [
		{ x: rect.x, y: rect.y, width: rect.width, height: inside.y - rect.y },
		{ x: rect.x, y: bottom(inside), width: rect.width, height: bottom(rect) - bottom(inside) },
		{ x: rect.x, y: inside.y, width: inside.x - rect.x, height: inside.height },
		{ x: right(inside), y: inside.y, width: right(rect) - right(inside), height: inside.height },
	].filter(wide)
}

const area = (rect: Rect) => rect.width * rect.height

/**
 * The part of the window on its display, the one holding most of it, without slivers; all of it when no
 * displays are given. With "Displays have separate Spaces" (macOS's default), a window overhanging another
 * display is drawn on its own display only.
 */
const onDisplays = (frame: Rect, displays: ReadonlyArray<Rect>): ReadonlyArray<Rect> => {
	if (displays.length === 0) return [frame]
	const parts = displays.flatMap((display) => {
		const part = intersection(frame, display)
		return part === null ? [] : [part]
	})
	const most = parts.reduce<Rect | null>(
		(best, part) => (best === null || area(part) > area(best) ? part : best),
		null,
	)
	return most !== null && wide(most) ? [most] : []
}

/** The parts of the window a person can see: on a display, and under no other app's window. */
export const leftInSight = (sight: WindowSight): ReadonlyArray<Rect> =>
	sight.inFront
		.filter(covers)
		.reduce<ReadonlyArray<Rect>>(
			(left, window) => left.flatMap((part) => subtract(part, window.frame)),
			onDisplays(sight.frame, sight.displays),
		)

/**
 * Whether the window is out of sight: off screen (minimized, on another desktop), or no strip of it
 * `SLIVER` wide shows on a display past the other apps' windows in front. An app hidden with ⌘H is off
 * screen too, but hiding Bark is not leaving its tab: that is `floatsOnLook`'s to say.
 */
export const outOfSight = (sight: WindowSight) => !sight.onScreen || leftInSight(sight).length === 0

/**
 * Whether a look at the window, after Bark stopped being the active app, floats its video: the window is
 * not the key one again, Bark is not hidden (⌘H), and the window is out of sight. A look the window server
 * did not answer in time (`null`) is looked at again; a second one unanswered in a row is taken as Bark
 * left, as before the window server could be asked.
 */
export const floatsOnLook = (sight: WindowSight | null, unansweredBefore: boolean) =>
	sight === null ? unansweredBefore : !sight.hidden && outOfSight(sight)

/**
 * When the window is looked at again after Bark stopped being the active app, in milliseconds since: the
 * app that takes over may order its window in front a moment after Bark hears of it, so one look as Bark
 * resigns often finds nothing in front. The looks stop once the window is key again, or out of
 * sight.
 */
export const LOOKS_MS: ReadonlyArray<number> = [0, 300, 800, 1600, 3000, 5000]

/**
 * After `LOOKS_MS`, how often the window is looked at again while Bark is still not the active app and a
 * tab on screen plays: an app that shows its window late, or one gone to over Bark later without Bark
 * hearing of it, still covers it.
 */
export const LOOK_AGAIN_MS = 5000

/**
 * Whether a tab's video in Picture in Picture, played by `engine`, goes back into its page when another
 * tab's, played by `newcomer`, goes in: one floating player at a time. Chromium keeps one for
 * all its pages, so it replaces its own already; WebKit's floats in the system's player, which knows
 * nothing of Chromium's, and neither did Chromium of WebKit's.
 */
export const leavesForNewcomer = (engine: EngineName, newcomer: EngineName) =>
	!(engine === "Chromium" && newcomer === "Chromium")

/**
 * The tabs whose video goes back into its page as `newcomer`'s floats, of those `floating` now: every
 * other one `leavesForNewcomer` says goes.
 */
export const othersToLand = <Id>(
	floating: ReadonlyArray<{ readonly id: Id; readonly engine: EngineName }>,
	newcomer: { readonly id: Id; readonly engine: EngineName },
): ReadonlyArray<Id> =>
	floating
		.filter((each) => each.id !== newcomer.id && leavesForNewcomer(each.engine, newcomer.engine))
		.map((each) => each.id)

/**
 * Why a tab left the screen: another tab of its profile was selected, or another profile (Arc's space)
 * was. Arc floats the video of a tab left for another tab, and not for another space: the tab stays in its
 * space, still playing, as it does when you go to another app.
 */
export type Leaving = "Tab" | "Profile"

export const floatsOnLeaving = (leaving: Leaving) =>
	Match.value(leaving).pipe(
		Match.when("Tab", () => true),
		Match.when("Profile", () => false),
		Match.exhaustive,
	)
