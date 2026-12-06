/**
 * What is behind the shot: a named background, one made from the shot's own colours (`auto`), or a CSS
 * colour or gradient of the agent's own. Each is the declarations of the canvas's background layer.
 *
 * The meshes are a base colour under four soft blobs, one toward each corner, which is what reads as a
 * mesh gradient without one of the colours ever going muddy in the middle.
 */
import { ShotBackground } from "@bark/control"
import { Schema } from "effect"
import { oklch, type Palette } from "./color.ts"

/** A colour and how far it reaches, as a share of the canvas. */
type Blob = readonly [color: string, reach?: number]

/** A base colour under blobs at the top left, top right, bottom right and bottom left. */
const mesh = (base: string, topLeft: Blob, topRight: Blob, bottomRight: Blob, bottomLeft: Blob) => {
	const blob = (at: string, [color, reach = 58]: Blob) =>
		`radial-gradient(at ${at}, ${color} 0, transparent ${reach}%)`
	return `background-color:${base};background-image:${[
		blob("12% 10%", topLeft),
		blob("90% 8%", topRight),
		blob("88% 92%", bottomRight),
		blob("8% 90%", bottomLeft),
	].join(",")}`
}

/** Lines every `cell` pixels, fading out from the middle, with a wash of light at the top. */
const grid = (base: string, line: string, glow: string, cell: number) =>
	[
		`background-color:${base}`,
		`background-image:radial-gradient(ellipse 80% 60% at 50% 0, ${glow}, transparent 70%),linear-gradient(${line} 1px, transparent 1px),linear-gradient(90deg, ${line} 1px, transparent 1px)`,
		`background-size:100% 100%,${cell}px ${cell}px,${cell}px ${cell}px`,
		"background-position:0 0,center,center",
	].join(";")

const dots = (base: string, dot: string, glow: string, cell: number) =>
	[
		`background-color:${base}`,
		`background-image:radial-gradient(ellipse 80% 60% at 50% 0, ${glow}, transparent 70%),radial-gradient(${dot} ${Math.max(1, cell / 16)}px, transparent ${Math.max(1, cell / 16) + 0.5}px)`,
		`background-size:100% 100%,${cell}px ${cell}px`,
		"background-position:0 0,center",
	].join(";")

type Named = Exclude<ShotBackground, "auto" | "transparent">

/** The named backgrounds, as the canvas's declarations at `unit` pixels to the canvas's own scale. */
const NAMED = {
	aurora: () => mesh("#3b3fa8", ["#22d3ee", 55], ["#a855f7", 60], ["#34d399", 55], ["#6366f1", 60]),
	sunset: () => mesh("#fb7185", ["#fdba74"], ["#f472b6"], ["#7c3aed", 62], ["#fb923c"]),
	ocean: () => mesh("#0ea5e9", ["#67e8f9"], ["#3b82f6"], ["#1e3a8a", 62], ["#22d3ee"]),
	candy: () => mesh("#f0abfc", ["#fbcfe8"], ["#c4b5fd"], ["#93c5fd", 62], ["#f9a8d4"]),
	peach: () => mesh("#fdc9a8", ["#fecdd3"], ["#fde68a"], ["#fda4af", 60], ["#fed7aa"]),
	mint: () => mesh("#86efac", ["#d9f99d"], ["#67e8f9"], ["#34d399", 60], ["#a5f3fc"]),
	lavender: () => mesh("#c4b5fd", ["#e9d5ff"], ["#f5d0fe"], ["#818cf8", 62], ["#bfdbfe"]),
	sky: () => mesh("#93c5fd", ["#e0f2fe"], ["#a5b4fc"], ["#60a5fa", 60], ["#bae6fd"]),
	ember: () => mesh("#9f1239", ["#fb923c", 55], ["#ef4444"], ["#450a0a", 65], ["#be123c"]),
	forest: () => mesh("#166534", ["#4ade80", 50], ["#0d9488"], ["#052e16", 65], ["#3f6212"]),
	midnight: () => mesh("#0b1020", ["#1d4ed8", 55], ["#6d28d9", 55], ["#020617", 65], ["#312e81", 55]),
	graphite: () => mesh("#18181b", ["#3f3f46", 60], ["#27272a"], ["#09090b", 65], ["#1f1f23"]),
	ink: () => "background-color:#0a0a0b",
	paper: () => mesh("#f1ede4", ["#fbf9f4"], ["#f5efe2"], ["#e2dccd", 62], ["#ece6d9"]),
	snow: () => mesh("#eef0f4", ["#ffffff"], ["#f1f3f8"], ["#dde1ea", 62], ["#e8ebf1"]),
	sand: () => mesh("#e3d3bd", ["#f1e7d6"], ["#e9d2b8"], ["#cdb79b", 62], ["#ead9c3"]),
	grid: (unit) => grid("#09090c", "rgb(255 255 255 / 0.07)", "rgb(99 102 241 / 0.28)", 48 * unit),
	"grid-light": (unit) => grid("#f7f7f8", "rgb(15 23 42 / 0.07)", "rgb(99 102 241 / 0.14)", 48 * unit),
	dots: (unit) => dots("#f7f7f8", "rgb(15 23 42 / 0.2)", "rgb(99 102 241 / 0.12)", 26 * unit),
	"dots-dark": (unit) => dots("#09090c", "rgb(255 255 255 / 0.2)", "rgb(99 102 241 / 0.26)", 26 * unit),
} satisfies { readonly [Name in Named]: (unit: number) => string }

/**
 * The shot's own colours as a mesh: its accent turned a little each way round, deeper under a dark shot.
 * A shot in greys gets a quiet neutral that sets it off instead.
 */
const fromShot = (palette: Palette) => {
	const accent = palette.accent
	if (accent === null)
		return palette.dark
			? mesh("#1b1c22", ["#34363f", 60], ["#2a2733"], ["#0c0c10", 65], ["#22242c"])
			: mesh("#d5dbe6", ["#eef1f6"], ["#dedbec"], ["#bcc5d6", 62], ["#e3e8f0"])
	const { hue } = accent
	// Neighbouring hues only: turned further, a mesh becomes a rainbow that fights the shot.
	return palette.dark
		? mesh(
				oklch(0.38, 0.12, hue),
				[oklch(0.52, 0.15, hue + 24), 58],
				[oklch(0.44, 0.16, hue - 22), 58],
				[oklch(0.22, 0.08, hue + 8), 64],
				[oklch(0.56, 0.12, hue - 30), 55],
			)
		: mesh(
				oklch(0.74, 0.12, hue),
				[oklch(0.86, 0.09, hue + 28), 58],
				[oklch(0.7, 0.16, hue - 22), 58],
				[oklch(0.58, 0.18, hue + 10), 62],
				[oklch(0.88, 0.07, hue - 30), 55],
			)
}

/** What a colour or gradient of one's own may be written with: no `;`, braces, quotes or escapes. */
const PAINT = /^[\w#%(),.\s+/-]{1,600}$/

/** What a paint may not call: anything that loads, or reads the page it is in. */
const CALLS = /\b(url|image-set|image|element|paint|var|attr|env)\s*\(/i

/** Whether every `(` in `value` is closed, and none closed that was not opened. */
const balanced = (value: string) => {
	let open = 0
	for (const character of value) {
		if (character === "(") open++
		if (character === ")" && --open < 0) return false
	}
	return open === 0
}

/**
 * Whether `value` could be a CSS colour or gradient: plain enough to sit in a style sheet without ending
 * its declaration or swallowing the rules after it, and loading nothing. The page itself says whether CSS
 * takes it (`measure.ts`).
 */
export const isPaint = (value: string) => PAINT.test(value) && balanced(value) && !CALLS.test(value)

/**
 * The canvas's background declarations for `background`: a name, `auto`, `transparent`, or a paint of
 * one's own, which must have passed `isPaint`. `unit` is how many pixels one of the design's is.
 */
export const backgroundOf = (background: string, palette: Palette, unit: number): string => {
	const name = background.trim().toLowerCase()
	if (!Schema.is(ShotBackground)(name)) return `background:${background.trim()}`
	if (name === "transparent") return "background:transparent"
	if (name === "auto") return fromShot(palette)
	return NAMED[name](unit)
}

/** Whether `background` is one of the names, `auto` and `transparent` among them. */
export const isNamedBackground = (background: string) =>
	Schema.is(ShotBackground)(background.trim().toLowerCase())
