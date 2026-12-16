/**
 * The theme editor, the profile editor, the downloads card and the feedback sheet (`ThemeEditor.ts`,
 * `ProfileEditor.ts`, `Downloads.ts`, `Feedback.ts`). Each recipe is the `styles.css` rule for the same
 * class, in the same measures. These come after the shared recipes in `Panels.ts` and `Settings.ts`,
 * and have the last word on a part they name.
 */
import { backdropOf, type BrowserState, CONTENT_INSET, DEFAULT_THEME, pageTopOf } from "@bark/protocol"
import { averageColor, blendedColors, grainOpacity, shownTheme } from "../theme.ts"
import type { Node } from "./Host.ts"
import { mixSrgb } from "./mix.ts"
import { FIELD_INKS } from "./Popovers.ts"
import { backdropPaint, nativeStyle, type ShellStyle, themePaint } from "./Styles.ts"

type Size = { width: number; height: number }
type Attrs = Record<string, string>

/** `.te-popover`: its width, the padding round its parts, and the pad's height. */
const EDITOR = { width: 292, padding: 6, pad: 278 }
/** What the popover holds: the pad, the themes' row (12 + 32 + 6) and the dials' (4 + 60 + 8). */
const EDITOR_HEIGHT = 2 * EDITOR.padding + EDITOR.pad + 50 + 72
/** `.te-dials`: its insets, the gap between the wave and the dial, and the dial's side. */
const DIALS = { left: 12, right: 10, gap: 14, dial: 60 }
/** `.te-glow.at-<n>`: where each glow's box starts, as shares of the page. It is 28% of it wide. */
const GLOWS = [
	[0.46, 0.14],
	[0.6, 0.1],
	[0.53, 0.22],
	[0.64, 0.32],
	[0.72, 0.06],
] as const
/** `.te-glow`: `filter: blur(56px)` at half strength. */
const GLOW = { blur: 56, opacity: 0.5 }
/** `.icon-picker`: `--picker-width`, its padding, and the room it keeps from the point it sits by. */
const PICKER = { width: 268, padding: 12, margin: 14 }
/** A choice's side: an eighth of the picker inside its padding, less the grid's 2px gaps. */
const CHOICE = (PICKER.width - 2 * PICKER.padding - 7 * 2) / 8
/** `.dl-grid`: `repeat(auto-fill, minmax(164px, 1fr))` with a 4px gap, inside `4px 10px 12px`. */
const GRID = { column: 164, gap: 4, side: 10 }
/** `.dl-tile`: its padding at the sides, and the ring over a tile's picture. */
const TILE = { side: 8, ring: 40 }

// `light|dark` is CSS `light-dark()`, `a+b@n` its `color-mix` and `a@n` a share of `a`'s alpha.
/** `light-dark(rgb(0 0 0 / 7%), rgb(255 255 255 / 11%))`: a pad control that is on or pointed at. */
const LIT = "#00000012|#ffffff1c"
// `--dl-hover`, `--dl-pressed` and `--dl-well`: shares of the text colour.
const DL_HOVER = "ink-text@0.07"
const DL_PRESSED = "ink-text@0.11"
const DL_WELL = "ink-text@0.05"

const centred: ShellStyle = { layout: "row", justify: "center" }
const part = (style: ShellStyle, extra: Attrs = {}): Attrs => ({ ...nativeStyle(style, false), ...extra })
const over = { absolute: "1", left: "0", top: "0", width: "100%", height: "100%" } satisfies Attrs

const recipes = new Map<string, Attrs>(
	Object.entries({
		// The theme editor (`.te-*`).
		"te-pad": part({ height: EDITOR.pad, radius: 14 }, { clip: "1", ring: "#00000014|#ffffff0f" }),
		"te-modes": part({ layout: "row", gap: 6 }, { absolute: "1", top: "18" }),
		"te-mode": part({ ...centred, width: 26, height: 26, radius: 7, foreground: "muted" }),
		"te-pad-buttons": part({ layout: "row", gap: 10 }, { absolute: "1", top: String(EDITOR.pad - 40) }),
		"te-pad-button": part(
			{ ...centred, width: 26, height: 26, radius: 7, foreground: "muted" },
			{ hover: LIT, hoverGroup: "1" },
		),
		"te-row": part({ layout: "row", gap: 2, inset: [12, 0, 6, 0] }),
		"te-page": part({ ...centred, width: 22, height: 28, radius: 6, foreground: "muted" }),
		"te-themes": part({ layout: "row", justify: "center", gap: 6, inset: [4, 0, 4, 0], expand: true }),
		"te-theme": part({ width: 24, height: 24 }, { hoverGroup: "1" }),
		"te-swatch": part(
			{ ...centred, width: 24, height: 24, radius: 12 },
			// `inset 0 0 0 0.5px`, over the theme's picture.
			{ after: "0 0 0 0 - - 12 - 0.5 #00000024|#ffffff2e", hoverScale: "1.12" },
		),
		// `top: -5px; right: -5px`, shown while the pointer is on its theme.
		"te-theme-delete": part(
			{ ...centred, width: 14, height: 14, radius: 7, background: "palette", foreground: "text" },
			{ pin: "- -5 -5 -", shadows: "0 1 3 0 #00000040", reveal: "1" },
		),
		"te-dials": part({ layout: "row", gap: DIALS.gap, inset: [4, DIALS.right, 8, DIALS.left] }),
		"te-wave": part({ expand: true, height: 52 }),
		"te-dial": part({ width: DIALS.dial, height: DIALS.dial, radius: DIALS.dial / 2 }),
		// The profile editor (`.icon-picker*`, `.icon-*`).
		"icon-picker-title": part({ layout: "row", gap: 8, margin: [0, 2, 10, 2], weight: 600 }),
		"icon-grid": part({ gap: 2 }, { columns: "8" }),
		"icon-choice": part(
			{ ...centred, height: CHOICE, radius: 8, foreground: "muted", hover: "tile-hover" },
			{ pressScale: "0.9", hoverGroup: "1", focusRing: "2 -2 ink-text" },
		),
		"icon-picker-rule": part({ height: 1, margin: [8, 2, 8, 2], background: "line" }),
		// The downloads card (`.dl-*`).
		"dl-list": part({ expand: true, padding: 8 }, { clip: "1", gap: "0" }),
		"dl-row": part(
			{ layout: "row", gap: 11, height: 56, inset: [0, 8, 0, 6], radius: 12 },
			{ hover: DL_HOVER, press: DL_PRESSED, hoverGroup: "1" },
		),
		"dl-tile": part(
			{ gap: 8, inset: [8, TILE.side, 10, TILE.side], radius: 12 },
			{ hover: DL_HOVER, press: DL_PRESSED, hoverGroup: "1" },
		),
		"dl-thumb": part(
			{ width: 40, height: 40, radius: 7, background: "palette" },
			{ shadows: "0 0 0 0.5 #00000024;0 1 3 0 #00000024" },
		),
		"dl-kind": part({ ...centred, size: 9, weight: 750, tracking: 0.36, foreground: "muted" }, over),
		"dl-ring": part({ foreground: "accent" }, { absolute: "1", inert: "1" }),
		"dl-text": part({ expand: true, gap: 1 }, { shrink: "1" }),
		"dl-name": part({ size: 13.5, weight: 620, tracking: -0.0675 }),
		"dl-detail": part({ size: 12, weight: 500, foreground: "muted", numeric: "tabular" }),
		"dl-bar": part({ height: 3, radius: 2, margin: [4, 0, 0, 0] }, { fill: "ink-accent@0.18" }),
		"dl-round": part(
			{ ...centred, width: 26, height: 26, radius: 13, foreground: "muted" },
			{ hover: DL_HOVER },
		),
		"dl-peek-footer": part({ ...centred, height: 40 }, { ruleTop: "ink-line" }),
		"dl-show-all": part(
			{
				layout: "row",
				gap: 4,
				height: 26,
				inset: [0, 10, 0, 10],
				radius: 8,
				size: 12,
				weight: 620,
				foreground: "muted",
			},
			{ hover: DL_HOVER, hoverGroup: "1" },
		),
		"dl-empty": part({
			expand: true,
			align: "center",
			justify: "center",
			gap: 8,
			padding: 12,
			size: 12.5,
			foreground: "muted",
		}),
		"dl-header": part({ layout: "row", gap: 8, inset: [14, 12, 8, 18] }),
		"dl-count": part(
			{
				inset: [1, 7, 1, 7],
				radius: 10,
				size: 11.5,
				weight: 650,
				foreground: "muted",
				numeric: "tabular",
			},
			{ fill: DL_HOVER },
		),
		"dl-folder": part(
			{ layout: "row", gap: 6, height: 28, inset: [0, 11, 0, 9], radius: 8, size: 12, weight: 620 },
			{ fill: DL_HOVER, hover: DL_PRESSED },
		),
		// The feedback sheet (`.feedback-*`). Its buttons and its switch are Settings' own.
		"feedback-head": part({ layout: "row", justify: "between", gap: 12 }),
		"feedback-heading": part({ inset: [0, 0, 0, 2], size: 14, weight: 600, foreground: "text" }),
		"feedback-attachments": part({ gap: 2 }),
		"feedback-check": part(
			{ layout: "row", gap: 8, inset: [4, 2, 4, 2], radius: 6, size: 12, foreground: "muted" },
			{ focusRing: "2 1 ink-accent" },
		),
		"feedback-box": part(
			{ ...centred, width: 14, height: 14, radius: 4, background: "card", foreground: "palette" },
			{ shadows: "0 0 0 1 ink-text@0.25|#ffffff40 inset" },
		),
		"feedback-label": part({ layout: "row", gap: 0 }, { shrink: "1" }),
		"feedback-foot": part({ layout: "row", gap: 8, inset: [2, 0, 0, 0] }),
		"feedback-status": part({ expand: true, size: 11.5, foreground: "muted" }, { shrink: "1" }),
	}),
)

// A control arrives with the overlay documents' generic button or field recipe. Its own rule
// replaces that box whole, as an author rule replaces the browser's.
const CONTROLS = new Set(["button", "input", "textarea", "hr"])
const BOX = [
	"axis",
	"align",
	"justify",
	"gap",
	"width",
	"height",
	"radius",
	"fill",
	"fillEnd",
	"hover",
	"press",
	"shadow",
	"grow",
	...["padding", "margin"].flatMap((edge) =>
		["top", "right", "bottom", "left"].map((side) => edge + "-" + side),
	),
]
// `opacity` under `:disabled`, by class.
const DISABLED = new Map([
	["te-pad-button", "0.35"],
	["te-page", "0.3"],
])
// A glyph's side in each part that sets one (`.dl-round .icon` and the like); 16 elsewhere.
const GLYPHS: readonly (readonly [part: string, side: string])[] = [
	["te-import", "13"],
	["te-theme-delete", "8"],
	["dl-round", "14"],
	["dl-show-all", "12"],
	["dl-empty", "22"],
	["dl-folder", "14"],
	["feedback-box", "10"],
]
// The ink a part's glyph and words take while the pointer is on it (`:hover { color }`).
const HOVER_INK: readonly (readonly [part: string, ink: string])[] = [
	["te-mode", "ink-text"],
	["te-pad-button", "ink-text"],
	["te-page", "ink-text"],
	["te-import", "ink-text"],
	["icon-choice", "ink-accent"],
	["dl-show-all", "ink-text"],
]

const within = (n: Node, name: string) => {
	for (let up = n.parent, depth = 0; up && depth < 5; up = up.parent, depth++) if (up.has(name)) return up
	return undefined
}

/**
 * How much of a disc of `radius` is left `distance` from its middle once a Gaussian blur of `sigma`
 * has spread it (CSS `filter: blur()` on a round part), from 0 to 1.
 */
export const blurredDisc = (radius: number, sigma: number, distance: number) => {
	const steps = 32
	let sum = 0
	// The disc's own area, weighed by the blur's bell about the point asked for.
	for (let i = 0; i < steps; i++) {
		const rho = ((i + 0.5) / steps) * radius
		for (let j = 0; j < steps; j++) {
			const theta = ((j + 0.5) / steps) * 2 * Math.PI
			const apart = distance * distance + rho * rho - 2 * distance * rho * Math.cos(theta)
			sum += Math.exp(-apart / (2 * sigma * sigma)) * rho
		}
	}
	return (sum * (radius / steps) * ((2 * Math.PI) / steps)) / (2 * Math.PI * sigma * sigma)
}

/** Where the page starts, which the blank page covers and the popover hangs by (`--page-left`). */
const sidebarSpace = (state: BrowserState) =>
	state.sidebarVisible || state.sidebarFloating ? state.sidebarWidth : CONTENT_INSET

/**
 * The theme editor's popover in a window `h` tall: 14 into the page and 8 over its foot, as tall as
 * what it holds while the window has the room (`max-height: calc(100vh - 32px)`).
 */
export const editorBox = (state: BrowserState, h: number, w: number) => {
	const height = Math.max(1, Math.min(EDITOR_HEIGHT, h - 32))
	const gap = sidebarSpace(state) + 14
	return {
		left: state.sidebarSide === "Right" ? Math.max(CONTENT_INSET, w - gap - EDITOR.width) : gap,
		top: h - CONTENT_INSET - 8 - height,
		width: EDITOR.width,
		height,
	}
}

/** The wave's track: what the dials' row leaves beside the dial. */
export const waveWidth = () =>
	EDITOR.width - 2 * EDITOR.padding - DIALS.left - DIALS.right - DIALS.gap - DIALS.dial

/** How tall a grid of `count` choices is: rows of square cells, 2 apart. */
const gridHeight = (count: number) => {
	const rows = Math.ceil(count / 8)
	return rows * CHOICE + Math.max(0, rows - 1) * 2
}

/**
 * The profile editor by the point it was opened from: above it, starting where it is, and below it
 * when there is no room above but there is below (`position-area: top span-right` with
 * `flip-block`). With room on neither side it stays above and moves into the window, as a box in a
 * position area does. `grids` is how many choices each of its grids holds.
 */
export const pickerBox = (anchor: { x: number; y: number }, grids: readonly number[], window: Size) => {
	// Its padding, the name (30 over a margin of 10), and a rule (1 between margins of 8) between grids.
	const height =
		2 * PICKER.padding +
		40 +
		grids.reduce((sum, count) => sum + gridHeight(count), 0) +
		Math.max(0, grids.length - 1) * 17
	const room = height + 2 * PICKER.margin
	const below = anchor.y < room && window.height - anchor.y - 1 >= room
	const above = Math.max(PICKER.margin, Math.min(anchor.y, window.height) - PICKER.margin - height)
	return {
		left: Math.max(0, Math.min(anchor.x, window.width - PICKER.width)),
		top: below ? anchor.y + 1 + PICKER.margin : above,
		width: PICKER.width,
		height,
		below,
	}
}

/** The downloads card: a peek as wide as the sidebar and as tall as its rows, or the big view. */
export const downloadsBox = (big: boolean, peek: number, sidebar: number, window: Size) => {
	const limit = Math.max(1, window.height - 62)
	const width = big ? Math.min(780, window.width - 24) : sidebar - 16
	const height = Math.min(big ? 620 : peek, limit)
	return { left: 8, top: window.height - 46 - height, width: Math.max(1, width), height }
}

/** How many tiles a row of the big view holds, and how wide each is. */
export const tileColumns = (card: number) => {
	const room = card - 2 * GRID.side
	const columns = Math.max(1, Math.floor((room + GRID.gap) / (GRID.column + GRID.gap)))
	return { columns, width: (room - (columns - 1) * GRID.gap) / columns }
}

// What a recipe paints with: the attributes whose values name colours.
const PAINTED = [
	"fill",
	"fillEnd",
	"color",
	"hover",
	"press",
	"hoverColor",
	"ring",
	"shadows",
	"focusFill",
	"focusShadows",
	"focusRing",
	"placeholderInk",
	"caret",
	"selection",
]
/**
 * The profile editor is drawn in the theme of the profile it edits, which need not be the one the
 * window shows: its colours are spelled out from that theme, where a role would give the window's.
 */
const painter = (state: BrowserState) => {
	const overlay = state.overlay
	if (overlay?._tag !== "EditProfile") return undefined
	const profile = state.profiles.find((each) => each.id === overlay.id)
	const theme = state.themes.find((each) => each.id === profile?.themeId) ?? DEFAULT_THEME
	if (theme.id === shownTheme(state).theme.id) return undefined
	const table = themePaint({ backdrop: backdropOf(theme, state.appearance), page: null })
	const dark = table.scheme === "dark"
	const roles = Object.keys(table)
		.filter((role) => table[role]?.startsWith("#"))
		.sort((a, b) => b.length - a.length)
	const role = new RegExp(`(?<![\\w#-])(${roles.join("|")})(?![\\w-])`, "g")
	const choice = /([^\s;|]+)\|([^\s;|]+)/g
	return (a: Attrs) => {
		for (const key of PAINTED) {
			const value = a[key]
			if (value === undefined) continue
			a[key] = value
				.replace(choice, (_, light: string, other: string) => (dark ? other : light))
				.replace(role, (name: string) => table[name] ?? name)
		}
	}
}

export function cardStyle(n: Node, a: Attrs, { width: w, height: h }: Size, state: BrowserState | null) {
	const parent = n.parent
	const picker = n.has("icon-picker") ? n : within(n, "icon-picker")
	const repaint = picker && state ? painter(state) : undefined
	if (n.tag === "text") {
		const ink = HOVER_INK.find(([name]) => parent?.has(name))?.[1]
		if (ink !== undefined && !parent?.has("chosen") && !parent?.has("selected")) a.hoverColor = ink
		// An emoji in a choice lights up with it, and keeps its own colours.
		if (parent?.has("profile-emoji") && picker) a.hoverColor = "ink-accent"
		repaint?.(a)
		return
	}
	const classes = n.style?.classes ?? []
	const has = (name: string) => classes.includes(name)
	const style = (s: ShellStyle) => Object.assign(a, nativeStyle(s, false))
	const disabled = n.attrs.has("disabled")
	let mine = false
	for (const name of classes) {
		const recipe = recipes.get(name)
		if (!recipe) continue
		if (!mine && CONTROLS.has(n.tag)) for (const key of BOX) delete a[key]
		mine = true
		Object.assign(a, recipe)
		const dimmed = DISABLED.get(name)
		if (disabled && dimmed !== undefined) a.opacity = dimmed
	}
	if (mine && disabled) {
		delete a.hover
		delete a.press
		delete a.pressScale
	}

	themeEditor(n, a, { width: w, height: h }, state)
	downloads(n, a, { width: w, height: h }, state)

	// The profile editor.
	if (has("icon-picker") && state?.overlay?._tag === "EditProfile") {
		const grids = n.children.filter((c) => c.has("icon-grid")).map((c) => c.children.length)
		const box = pickerBox(state.overlay.anchor, grids, { width: w, height: h })
		style({ background: "sheet", shadow: "site", width: box.width, radius: 16, padding: PICKER.padding })
		Object.assign(a, {
			absolute: "1",
			left: String(box.left),
			top: String(box.top),
			height: String(box.height),
			panel: "1",
			gap: "0",
			color: "ink-text",
		})
	}
	if (has("icon-choice") && has("chosen")) {
		// `.icon-choice.chosen` comes after `:hover`, so the chosen one keeps its fill under the pointer.
		delete a.hover
		Object.assign(a, {
			fill: "ink-accent@0.18",
			color: "ink-accent",
			shadows: "0 0 0 1.5 focus inset",
		})
	}
	if (parent?.has("icon-picker-title")) {
		if (has("profile-glyph")) a.color = "ink-accent"
		if (has("profile-emoji")) a.size = "16"
	}
	if (has("profile-emoji") && parent?.has("icon-choice")) a.size = "17"
	// A glyph comes in the accent, which is the title's and the chosen one's alone.
	if (has("profile-glyph") && parent?.has("icon-choice") && !parent.has("chosen")) a.color = "ink-muted"
	if (has("profile-name-input")) {
		for (const key of BOX) delete a[key]
		// Rune sets a field's line at the top of its box, so the padding centres it in its 30.
		const pad = (30 - 13 * 1.3) / 2
		style({
			expand: true,
			height: 30,
			inset: [pad, 8, pad, 8],
			radius: 8,
			foreground: "text",
			weight: 600,
		})
		Object.assign(a, FIELD_INKS, {
			autofocus: "1",
			hover: "tile",
			focusFill: "well",
			focusShadows: "0 0 0 2 focus",
		})
	}

	// The feedback sheet: the palette's panel, narrower and with room round its parts.
	if (has("palette") && has("feedback")) {
		const width = Math.max(1, Math.min(520, w - 48))
		style({ width, padding: 14, gap: 10 })
		a.left = String((w - width) / 2)
	}
	if (has("feedback-field")) {
		for (const key of BOX) delete a[key]
		const area = n.tag === "textarea"
		// Five lines of the details at 1.4, or the title's one at the root's 1.3, inside `8px 10px`.
		style({
			height: area ? 5 * 13 * 1.4 + 16 : 13 * 1.3 + 16,
			inset: [8, 10, 8, 10],
			radius: 8,
			background: "card",
			foreground: "text",
			size: 13,
			leading: area ? 1.4 : 1.3,
		})
		Object.assign(a, FIELD_INKS, {
			shadows: "0 0 0 1 ink-line inset",
			focusShadows: "0 0 0 1 ink-accent inset;0 0 0 3 ink-accent@0.18",
		})
		if (!area) a.autofocus = "1"
		// `min-height: 96px`: in a window too short for the sheet, the details give up their room.
		else Object.assign(a, { shrink: "1", minHeight: "96" })
		if (n.attrs.has("readonly")) a.opacity = "0.6"
	}
	if (has("feedback-check")) a.shrink = "1"
	// The kinds are fixed while the report is sent, and look as they did: no rule dims them.
	if (has("settings-segment") && disabled && within(n, "feedback")) delete a.opacity
	if (has("feedback-box") && parent?.has("on")) {
		a.fill = "ink-accent"
		delete a.shadows
	}
	// The whole of the text colour, spelled apart from the role: the same value as a part had before
	// its recipe counts as inherited, and it would take the label's muted ink.
	if (n.tag === "strong" && parent?.has("feedback-label"))
		Object.assign(a, { color: "ink-text@1", weight: "500" })
	if (has("feedback-status") && has("failed")) a.color = "#c4321f|#ff7a66"

	if (has("icon") && parent) {
		// `.te-mode.selected { color: var(--text) }`: the mode that is on is marked by its fill.
		if (parent.has("te-mode") && parent.has("selected")) a.color = "ink-text"
		const side = GLYPHS.find(([name]) => parent.has(name))?.[1]
		if (side !== undefined) a.width = a.height = side
		const ink = HOVER_INK.find(([name]) => parent.has(name))?.[1]
		if (
			ink !== undefined &&
			!parent.has("chosen") &&
			!parent.has("selected") &&
			!parent.attrs.has("disabled")
		)
			a.hoverColor = ink
	}
	repaint?.(a)
}

function themeEditor(n: Node, a: Attrs, { width: w, height: h }: Size, state: BrowserState | null) {
	const has = (name: string) => n.has(name)
	const get = (name: string) => n.attrs.get(name)
	const parent = n.parent
	const inner = EDITOR.width - 2 * EDITOR.padding
	if (has("te-page-blank") && state) {
		const left = state.sidebarSide === "Right" ? CONTENT_INSET : sidebarSpace(state)
		const top = pageTopOf(state.addressBar)
		const width = Math.max(1, w - sidebarSpace(state) - CONTENT_INSET)
		const { backdrop } = shownTheme(state)
		const colors = blendedColors(backdrop)
		// `--backdrop-solid` under a wash of white: one colour, where the window has a gradient.
		delete a.end
		delete a.middle
		// A disc 28% of the page across, blurred by 56: a light as far out as the blur carries it,
		// fading as the blurred disc does.
		const radius = 0.14 * width
		const reach = radius + 2.5 * GLOW.blur
		const fall = Array.from({ length: 9 }, (_, i) => i / 8)
			.map((at) => `${at} ${blurredDisc(radius, GLOW.blur, at * reach).toFixed(3)}`)
			.join(" ")
		Object.assign(
			a,
			nativeStyle(
				// `corner-shape: round`, as the page it stands in for.
				{
					width,
					height: Math.max(1, h - top - CONTENT_INSET),
					radius: 10,
					corners: "round",
					shadow: "page",
				},
				false,
			),
			{
				absolute: "1",
				left: String(left),
				top: String(top),
				clip: "1",
				fill: mixSrgb("#ffffff", backdrop.scheme === "Light" ? 0.34 : 0.09, averageColor(colors)),
				lights: colors
					.slice(0, GLOWS.length)
					.map((color, i) => {
						const [x, y] = GLOWS[i] ?? [0, 0]
						const cy =
							(y * (h - top - CONTENT_INSET) + radius) / Math.max(1, h - top - CONTENT_INSET)
						return `${color}@${GLOW.opacity} ${x + 0.14} ${cy.toFixed(4)} ${reach} ${reach}`
					})
					.join(";"),
				lightsFall: fall,
			},
		)
	}
	if (has("te-glow") || has("te-wave-track") || has("te-wave-line")) a.hidden = "1"
	if (parent?.has("te-dial")) a.hidden = "1"
	if (has("te-popover") && state) {
		const box = editorBox(state, h, w)
		Object.assign(
			a,
			nativeStyle(
				{
					background: "palette",
					shadow: "palette",
					width: box.width,
					height: box.height,
					padding: EDITOR.padding,
					radius: 20,
					gap: 0,
				},
				false,
			),
			{
				absolute: "1",
				left: String(box.left),
				top: String(box.top),
				panel: "1",
				scroll: "1",
				shadows: "0 0 0 0.5 #0000001a|#ffffff1f inset",
				color: "ink-text",
			},
		)
	}
	// `left: 50%; translateX(-50%)`: centred on the pad, by their own widths.
	if (has("te-modes")) a.left = String((inner - (3 * 26 + 2 * 6)) / 2)
	if (has("te-pad-buttons")) a.left = String((inner - (3 * 26 + 2 * 10)) / 2)
	if (has("te-mode")) {
		a.hoverGroup = "1"
		if (has("selected")) Object.assign(a, { fill: LIT, color: "ink-text" })
		else delete a.fill
	}
	if (has("te-page")) a.hoverGroup = "1"
	if (has("te-handle")) {
		// The first colour's handle is the larger, and so is the one being dragged. Its white ring is
		// the box, with the colour laid inside it: a shadow here is drawn over a ring listed before it.
		const large = has("primary") || has("active")
		const [side, ring, blur] = large ? [32, 4, 12] : [22, 3, 10]
		const whole = side + 2 * ring
		Object.assign(a, nativeStyle({ width: whole, height: whole, radius: whole / 2 }, false), {
			absolute: "1",
			left: String(inner * Number(get("data-x")) - whole / 2),
			top: String(EDITOR.pad * Number(get("data-y")) - whole / 2),
			fill: "#ffffff",
			after: `${ring} ${ring} ${ring} ${ring} - - ${side / 2} ${get("title") ?? "ink-accent"}`,
			// `0 3px <blur> rgb(0 0 0 / 35%)` of the colour's own box, which is the ring's width smaller.
			shadows: `0 3 ${blur} ${-ring} #00000059`,
			inert: "1",
		})
		delete a.title
	}
	if (has("te-theme")) delete a.fill
	if (has("te-themes")) {
		// A full page of places is a little wider than the row has: centred, it spills off both ends.
		const places = n.children.length
		const spill = Math.max(0, places * 24 + (places - 1) * 6 - (inner - 2 * (22 + 2))) / 2
		if (spill > 0) a["margin-left"] = a["margin-right"] = String(-spill)
	}
	if (has("te-swatch")) {
		delete a.fill
		const theme = state?.themes.find((each) => each.id === get("data-theme"))
		// The theme's fill alone, as `backdropFill` paints a swatch: no light from the window's top.
		if (theme && state) {
			const backdrop = backdropOf(theme, state.appearance)
			Object.assign(a, backdropPaint(backdrop), { flat: "1" })
			// `.te-swatch::after`: the theme's own grain, 60 to a tile, over its colours.
			if (backdrop.grain > 0)
				a.noise = [grainOpacity(backdrop.grain), 60, averageColor(blendedColors(backdrop))].join(" ")
		}
		// `0 0 0 2px var(--palette), 0 0 0 3.5px var(--text)`: a ring 1.5 thick, 2 clear of the swatch.
		if (parent?.has("selected")) a.after = "-3.5 -3.5 -3.5 -3.5 - - 15.5 - 1.5 ink-text"
		if (has("te-import")) {
			delete a.after
			delete a.hoverScale
			Object.assign(a, { fill: "#0000000f|#ffffff17", color: "ink-muted", hoverGroup: "1" })
		}
	}
	if (n.tag === "input" && parent?.has("te-wave")) {
		for (const key of ["radius", "grow", "fill", "justify"]) delete a[key]
		Object.assign(a, { width: String(waveWidth()), height: "52", wave: String(waveWidth()) })
	}
	if (has("te-dial")) {
		const grain = Number(get("aria-valuenow") ?? "0") / 100
		Object.assign(a, {
			// `--knob-grain`: the knob is as grainy as it turns the theme, and never smooth.
			knobGrain: String(grainOpacity(Math.max(grain, 0.4))),
			range: get("aria-valuenow") ?? "0",
			label: "Grain",
			dial: within(n, "te-popover")?.has("dark") ? "dark" : "light",
			focusRing: "2 0 ink-accent",
		})
	}
}

function downloads(n: Node, a: Attrs, { width: w, height: h }: Size, state: BrowserState | null) {
	const has = (name: string) => n.has(name)
	const get = (name: string) => n.attrs.get(name)
	const parent = n.parent
	const style = (s: ShellStyle) => Object.assign(a, nativeStyle(s, false))
	const overlay = state?.overlay?._tag === "Downloads" ? state.overlay : undefined
	// `--dl-surface`: a sixth of the theme's colour in the palette's.
	const surface = () => averageColor(blendedColors(shownTheme(state).backdrop)) + "+ink-palette@0.16"
	const card = () =>
		downloadsBox(overlay?.expanded ?? false, 0, state?.sidebarWidth ?? 260, { width: w, height: h })
	const tile = within(n, "dl-tile")

	if (has("dl-bucket")) {
		// Over the sidebar's own bucket, which shows through it: it only takes the pointer.
		for (const key of BOX) delete a[key]
		const anchor = overlay?.anchor
		if (anchor)
			Object.assign(a, {
				absolute: "1",
				left: String(anchor.x),
				top: String(anchor.y),
				width: String(anchor.width),
				height: String(anchor.height),
				radius: "7",
			})
	}
	if (has("icon") && parent?.has("dl-bucket")) a.hidden = "1"
	if (has("dl-card")) {
		const box = downloadsBox(
			has("big") === true,
			Number(get("data-height") ?? 0),
			state?.sidebarWidth ?? 260,
			{
				width: w,
				height: h,
			},
		)
		style({ shadow: "palette", width: box.width, height: box.height, radius: 16, gap: 0 })
		Object.assign(a, {
			absolute: "1",
			left: String(state?.sidebarSide === "Right" ? w - box.width - box.left : box.left),
			top: String(box.top),
			panel: "1",
			clip: "1",
			fill: surface(),
			color: "ink-text",
			// `width 320ms var(--ease-out), height 320ms var(--ease-out)`: a peek grows into the big view.
			resize: "320",
		})
	}
	if (has("dl-tile")) a.width = String(tileColumns(card().width).width)
	// `.dl-card.big > *`: what the big view holds comes up 6 into place as it fades in, 80ms behind it.
	if (parent?.has("dl-card") && parent.has("big")) Object.assign(a, { enter: "80", enterBy: "6" })
	// The peek's own parts are gone at once when the big view takes their place: nothing fades them.
	if (parent?.has("dl-card") && parent.has("peek")) a.still = "1"
	if (has("dl-open")) {
		// `flex-direction`, `align-items` and `gap` are its row's or its tile's (`inherit`).
		for (const key of BOX) delete a[key]
		if (tile) style({ gap: 8, align: "stretch" })
		else style({ layout: "row", gap: 11, expand: true })
		a.shrink = "1"
	}
	if (has("dl-thumb")) {
		const failed = within(n, "failed")?.has("dl-row") || tile?.has("failed")
		if (failed) a.opacity = "0.5"
		if (tile) {
			// `aspect-ratio: 4 / 3` of the tile inside its padding, on the well with no edge.
			const side = tileColumns(card().width).width - 2 * TILE.side
			delete a.shadows
			Object.assign(a, {
				width: String(side),
				height: String(side * 0.75),
				radius: "10",
				fill: DL_WELL,
			})
		}
	}
	if (has("dl-kind")) {
		if (tile) Object.assign(a, { size: "15", tracking: "0.6" })
		if (within(n, "active")) a.opacity = "0"
	}
	if (n.tag === "img" && parent?.has("dl-thumb")) {
		// The row's picture fills its tile; the big view's rests on its well at its own shape, 10 in.
		if (tile) {
			const side = tileColumns(card().width).width - 2 * TILE.side
			Object.assign(a, {
				absolute: "1",
				left: "10",
				top: "10",
				width: String(side - 20),
				height: String(side * 0.75 - 20),
			})
		} else {
			// `object-fit: cover; object-position: top`: a page shows its head, in the thumb's own 40.
			Object.assign(a, over, { width: "40", height: "40", fit: "cover", fitAt: "top", radius: "7" })
		}
	}
	if (has("dl-ring")) {
		// `inset: 9px` of the row's picture, or 40 across in the middle of a tile's.
		const side = tileColumns(card().width).width - 2 * TILE.side
		const size = tile ? TILE.ring : 22
		const waiting = has("indeterminate")
		Object.assign(a, {
			left: String(tile ? (side - size) / 2 : 9),
			top: String(tile ? (side * 0.75 - size) / 2 : 9),
			width: String(size),
			height: String(size),
			arc: waiting ? "0.25" : (get("data-progress") ?? "0"),
		})
		if (waiting) a.spin = "0.9"
	}
	if (has("dl-text") && tile) style({ inset: [0, 4, 0, 4] })
	if (has("dl-detail") && within(n, "failed")) a.color = "blocked"
	if (has("dl-bar")) {
		a.progress = get("data-progress") ?? "0"
		if (has("indeterminate")) a.waiting = "1"
	}
	if (has("dl-round")) {
		a.hoverGroup = "1"
		// There on hover, always for a download in progress and in the header.
		if (!parent?.has("active") && !parent?.has("dl-header")) a.reveal = "1"
		if (tile)
			Object.assign(a, {
				pin: "- 14 14 -",
				fill: surface(),
				hover: "ink-palette",
				shadows: "0 1 3 0 #0000002e",
			})
	}
	if (has("icon") && parent?.has("dl-round")) a.hoverColor = "ink-text"
	if (n.tag === "h2" && parent?.has("dl-header")) style({ size: 17, weight: 700, tracking: -0.255 })
	if (has("dl-grid")) {
		// A row that wraps, of tiles as wide as a column. It is as tall as its lines until the card has
		// no more room, so they stay at its top (`align-content: start`) and scroll past that.
		style({ layout: "row", align: "stretch", gap: GRID.gap, inset: [4, GRID.side, 12, GRID.side] })
		Object.assign(a, { flexWrap: "1", scroll: "1", shrink: "1" })
	}
}
