/** The same exit budgets drive overlay retention and native playback. */
import { RAISED_TILE } from "../../design/Tokens.ts"
import * as exit from "../../overlay-exit.ts"

type Bezier = readonly [number, number, number, number]
type Spring = { readonly k: number; readonly c: number }
/** How a surface looks before it shows or once it has gone. A channel left out is at rest. */
export type RestPose = { readonly opacity?: number; readonly scale?: number; readonly y?: number }

export const easeOutCurve: Bezier = [0.32, 0.72, 0, 1]
const time = (ms: number, bezier: Bezier) => ({ ms, bezier })
const easeOut = (ms: number) => time(ms, easeOutCurve)
const spring = (k: number, c: number): Spring => ({ k, c })
/** Unit mass, by its undamped period. `bounce` is 1 less the damping ratio. */
function response(ms: number, bounce = 0) {
	const omega = (2000 * Math.PI) / ms
	return spring(omega * omega, 2 * omega * (1 - bounce))
}

// Unit-mass response periods fitted to the original travel and opacity curves.
// A single surface transform and its fade settle together on one clock.
export const glideRatio = 0.58
const fadeRatio = 1.235
const glide = (ms: number) => response(ms * glideRatio)
const fade = (ms: number) => response(ms * fadeRatio)
const enters = (travel: number, opacity: number) => response((travel * glideRatio + opacity * fadeRatio) / 2)
const settles = (ms: number) => response(ms * 0.94)
const leaves = (budget: number) => settles(budget - exit.EXIT_EARLY_MS)
const hidden = (scale = 1, y = 0) => ({ opacity: 0, scale, y })
const center = [0.5, 0.5] as const
const top = [0.5, 0] as const

// Every anchor is in local coordinates. The host can supply a measured arrow tip,
// or adjust either fraction by a fixed number of points once layout is known.
type Anchor = {
	at?: readonly [number, number]
	offset?: readonly [number, number]
	pivot?: boolean
	rise?: boolean
}
function panel(
	curve: Spring,
	budget: number,
	from: RestPose = hidden(),
	to: RestPose = hidden(),
	anchor: Anchor = {},
) {
	return { enter: { curve, pose: from }, exit: { curve: leaves(budget), pose: to }, anchor }
}
function littleArc(curve: Spring, from: RestPose, to: RestPose) {
	return { enter: { curve, pose: from }, exit: { curve: settles(140), pose: to }, anchor: {} as Anchor }
}

export const surfaces = {
	sheet: panel(enters(200, 140), exit.PALETTE_EXIT_MS, hidden(0.96)),
	palette: panel(enters(200, 140), exit.PALETTE_EXIT_MS, hidden(0.96), hidden(), { at: top }),
	scrim: panel(fade(180), exit.PALETTE_EXIT_MS),
	site: panel(enters(220, 160), exit.SITE_EXIT_MS, hidden(0.92), hidden(0.95), {
		at: top,
		pivot: true,
		rise: true,
	}),
	picker: panel(enters(220, 160), exit.ICON_PICKER_EXIT_MS, hidden(0.9), hidden(0.95), {
		at: [0, 0.5],
		offset: [12, 0],
	}),
	newMenu: panel(enters(260, 160), exit.NEW_MENU_EXIT_MS, hidden(0.85), hidden(0.9), {
		at: [0.9, 1],
		pivot: true,
	}),
	folder: panel(enters(90, 90), exit.FOLDER_PREVIEW_EXIT_MS, hidden(0.85), hidden(), {
		at: [0, 0.5],
		pivot: true,
	}),
	menu: panel(enters(180, 120), exit.MENU_EXIT_MS, hidden(0.96), hidden(), { at: [0, 0] }),
	downloads: panel(enters(220, 160), exit.DOWNLOADS_EXIT_MS, hidden(0.94, 6), hidden(0.96, 6), {
		at: [0, 1],
		offset: [14, 22],
	}),
	theme: panel(
		response(220 * glideRatio, 0.2),
		exit.THEME_EDITOR_EXIT_MS,
		hidden(0.96, 6),
		hidden(0.96, 6),
		{ at: [0.2, 1] },
	),
	themeBlank: panel(fade(180), exit.THEME_EDITOR_EXIT_MS),
	find: panel(enters(200, 140), exit.FIND_EXIT_MS, hidden(0.97, -6), hidden(0.98, -4), { at: top }),
	peek: panel(enters(220, 150), exit.PEEK_EXIT_MS, hidden(0.98, 12)),
	peekScrim: panel(fade(150), exit.PEEK_EXIT_MS),
	importSheet: panel(enters(380, 220), exit.SHEET_EXIT_MS, hidden(0.965, 16), hidden(0.985, 6), {
		at: center,
	}),
	importScrim: panel(fade(260), exit.SHEET_EXIT_MS),
	littleToast: littleArc(response(250, 0.5), hidden(0.92, 6), hidden(0.98, 2)),
	littlePage: littleArc(fade(140), hidden(), hidden()),
	// The toast inside rises on its own spring. Its parent enters fully visible.
	littleSaid: littleArc(fade(140), {}, hidden(0.98, 2)),
}

const flightMs = 320
export const springs = {
	tint: fade(120),
	morph: response(420, 0.3),
	lift: response(340, 0.35),
	progress: glide(200),
	swipe: response(244),
	glide: glide(flightMs),
	unfold: glide(300),
	fold: glide(260),
	turn: response(192, 0.24),
	press: response(120, 0.24),
	tilt: spring(220, 16),
	toggle: glide(200),
	tabAgent: glide(200),
	widget: response(160),
	sectionIn: enters(280, 200),
	sectionOut: leaves(exit.SITE_EXIT_MS),
	tipIn: fade(120),
	tipOut: settles(120),
	afterFlight: fade(160),
	carryIn: response(260, 0.2),
	carryOut: settles(180),
	// Settles beside the row's 120 ms highlight: a 420/30 spring at 3.5 times the speed, as bouncy.
	raise: spring(5145, 105),
}

export const tweens = {
	hover: time(120, [0.25, 0.1, 0.25, 1]),
	lean: easeOut(240),
	reload: easeOut(620),
}
/** Settings' tile on the row that is chosen or under the pointer. */
export const raised = RAISED_TILE
/** Settings' highlight on its way to the chosen row, and a switch's knob. Milliseconds on `easeOutCurve`. */
export const glides = { row: 230, knob: 200 }
export const lift = { row: 1.025, tile: 1.06 }
export const pulse = { ms: 2000, low: 0.35 }
export const spinnerMs = 800
export const sweepMs = 1250
export const afterFlightMs = flightMs * glideRatio + 60

// Keyframe times in milliseconds. Each missing channel is at rest.
export type Beat = readonly [ms: number, scale?: number, opacity?: number]
export const sequences = {
	confirm: [[0, 0.3, 0], [120, 1.22], [240, 0.93], [360, 1.02], [480]],
	spark: [
		[0, 0.55, 0],
		[80, 0.72],
		[420, 1.12, 0],
	],
	ripple: [
		[0, 1, 0.8],
		[1350, 1.29, 0],
	],
	pop: [[0, 0.7, 0], [180, 1.07], [340, 0.99], [520]],
} satisfies Record<string, Beat[]>

// Arrow displacement, normalized to the depth of its dip. Hold at rest after frame 80 of 120.
export const bob = {
	ms: 2000,
	delayMs: 250,
	stops: [
		[0, 0],
		[0.0156, -0.0329],
		[0.0312, -0.1493],
		[0.0469, -0.3058],
		[0.0625, -0.4246],
		[0.0781, -0.4993],
		[0.0938, -0.5429],
		[0.1094, -0.565],
		[0.125, -0.5714],
		[0.1562, -0.5348],
		[0.1875, -0.3828],
		[0.2188, -0.0104],
		[0.25, 0.4741],
		[0.2812, 0.7668],
		[0.3125, 0.9142],
		[0.3438, 0.9816],
		[0.375, 1],
		[0.4115, 0.9257],
		[0.4479, 0.5721],
		[0.4844, 0.2943],
		[0.5208, 0.1534],
		[0.5573, 0.074],
		[0.5938, 0.029],
		[0.6302, 0.0065],
		[0.6667, 0],
		[1, 0],
	] as const,
}
