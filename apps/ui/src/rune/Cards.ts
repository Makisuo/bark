/**
 * The theme editor, the profile editor and the downloads card (`ThemeEditor.ts`, `ProfileEditor.ts`,
 * `Downloads.ts`), resolved declaratively from `BarkDesign.ts` across themes `profileEditor`,
 * `downloads`, and `cards`. Dynamic anchor/viewport geometry (`editorBox`, `pickerBox`,
 * `downloadsBox`, `tileColumns`), profile-theme repaints, and canvas/blur maths stay here.
 */
import {
	backdropOf,
	type BrowserState,
	CONTENT_INSET,
	DEFAULT_THEME,
	pageTopOf,
	SHADER_STARTERS,
	textureOf,
	ThemeTexture,
	withShader,
	withTexture,
} from "@bark/protocol"
import type { BrandedStyle, PrimitiveStateKey } from "@mapletechlabs/tessera/style"
import { Schema } from "effect"
import { averageColor, blendedColors, grainOpacity, shownTheme } from "../theme.ts"
import {
	barkThemes,
	cardStyles,
	downloadsStyles,
	extensionStyles,
	panelStyles,
	PICKER_CHOICE_SIZE,
	profileEditorStyles,
	resolveStyle,
} from "./BarkDesign.ts"
import type { Node } from "./Host.ts"
import { mixSrgb } from "./mix.ts"
import { backdropPaint, nativeStyle, type ShellStyle, themePaint } from "./Styles.ts"
import { numberRow } from "./Wire.ts"

const isTexture = Schema.is(ThemeTexture)

type Size = { width: number; height: number }
type Attrs = Record<string, string>

/** `.te-popover`: its width, the padding round its parts, and the pad's height. */
const EDITOR = { width: 292, padding: 6, pad: 278 }
/** What the popover holds: the pad, the themes' row (12 + 32 + 6), the textures' (4 + 28 + 8) and the dials' (4 + 60 + 8). */
const EDITOR_HEIGHT = 2 * EDITOR.padding + EDITOR.pad + 50 + 40 + 72
/** `.te-shader`: how wide it is where the window has the room, how far from the popover, and its parts apart. */
const SHADER_PANEL = { width: 520, least: 300, gap: 10, padding: 14, between: 10 }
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
const CHOICE = PICKER_CHOICE_SIZE
/** `.dl-grid`: `repeat(auto-fill, minmax(164px, 1fr))` with a 4px gap, inside `4px 10px 12px`. */
const GRID = { column: 164, gap: 4, side: 10 }
/** `.dl-tile`: its padding at the sides, and the ring over a tile's picture. */
const TILE = { side: 8, ring: 40 }

const DL_WELL = "ink-text@0.05"
const over = { absolute: "1", left: "0", top: "0", width: "100%", height: "100%" } satisfies Attrs

// Class -> strict Bark style for ThemeEditor (`.te-*`) & Downloads sub-elements (`.dl-*`).
const TE_CLASS_STYLES = new Map<string, BrandedStyle<"bark">>([
	["te-pad", cardStyles.tePad],
	["te-modes", cardStyles.teModes],
	["te-mode", cardStyles.teMode],
	["te-pad-buttons", cardStyles.tePadButtons],
	["te-pad-button", cardStyles.tePadButton],
	["te-row", cardStyles.teRow],
	["te-page", cardStyles.tePage],
	["te-themes", cardStyles.teThemes],
	["te-theme", cardStyles.teTheme],
	["te-swatch", cardStyles.teSwatch],
	["te-theme-delete", cardStyles.teThemeDelete],
	["te-textures", cardStyles.teTextures],
	["te-texture", cardStyles.teTexture],
	["te-dials", cardStyles.teDials],
	["te-wave", cardStyles.teWave],
	["te-dial", cardStyles.teDial],
	["te-shader-header", cardStyles.teShaderHeader],
	["te-shader-title", cardStyles.teShaderTitle],
	["te-starters", cardStyles.teStarters],
	["te-shader-field", cardStyles.teShaderField],
	["te-shader-said", cardStyles.teShaderSaid],
	["wrong", cardStyles.teShaderWrong],
	["te-knobs", cardStyles.teKnobs],
	["te-knob", cardStyles.teKnob],
	["te-knob-label", cardStyles.teKnobLabel],
	["te-knob-value", cardStyles.teKnobValue],
])

const DL_CLASS_STYLES = new Map<string, BrandedStyle<"bark">>([
	["dl-list", cardStyles.dlList],
	["dl-row", cardStyles.dlRow],
	["dl-tile", cardStyles.dlTile],
	["dl-thumb", cardStyles.dlThumb],
	["dl-kind", cardStyles.dlKind],
	["dl-ring", cardStyles.dlRing],
	["dl-text", cardStyles.dlText],
	["dl-name", cardStyles.dlName],
	["dl-detail", cardStyles.dlDetail],
	["dl-bar", cardStyles.dlBar],
	["dl-round", cardStyles.dlRound],
	["dl-peek-footer", cardStyles.dlPeekFooter],
	["dl-show-all", cardStyles.dlShowAll],
	["dl-empty", cardStyles.dlEmpty],
	["dl-header", cardStyles.dlHeader],
	["dl-count", cardStyles.dlCount],
	["dl-folder", cardStyles.dlFolder],
])

// Non-Tessera ThemeEditor HTML controls arrive with `Panels.ts` generic button/field attrs.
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

const GLYPHS: readonly (readonly [part: string, side: string])[] = [
	["te-import", "13"],
	["te-texture", "13"],
	["te-theme-delete", "8"],
	["dl-round", "14"],
	["dl-show-all", "12"],
	["dl-empty", "22"],
	["dl-folder", "14"],
]
const HOVER_INK: readonly (readonly [part: string, ink: string])[] = [
	["te-mode", "ink-text"],
	["te-pad-button", "ink-text"],
	["te-page", "ink-text"],
	["te-import", "ink-text"],
	["dl-show-all", "ink-text"],
]

const within = (n: Node, name: string) => {
	for (let up = n.parent, depth = 0; up && depth < 10; up = up.parent, depth++) if (up.has(name)) return up
	return undefined
}
const tsTag = (n: Node | undefined) => n?.attrs.get("data-ts")
const tsPart = (n: Node | undefined) => n?.attrs.get("data-ts-part")
const isChosenChoice = (n: Node | undefined) =>
	n !== undefined &&
	(n.has("chosen") || (tsPart(n) === "control" && n.parent?.attrs.has("data-selected") === true))

/**
 * How much of a disc of `radius` is left `distance` from its middle once a Gaussian blur of `sigma`
 * has spread it (CSS `filter: blur()` on a round part), from 0 to 1.
 */
export const blurredDisc = (radius: number, sigma: number, distance: number) => {
	const steps = 32
	let sum = 0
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
const pageLeft = (state: BrowserState) => (state.sidebarVisible ? state.sidebarWidth : CONTENT_INSET)

/**
 * The theme editor's popover in a window `h` tall: 14 into the page and 8 over its foot, as tall as
 * what it holds while the window has the room (`max-height: calc(100vh - 32px)`).
 */
export const editorBox = (state: BrowserState, h: number) => {
	const height = Math.max(1, Math.min(EDITOR_HEIGHT, h - 32))
	return { left: pageLeft(state) + 14, top: h - CONTENT_INSET - 8 - height, width: EDITOR.width, height }
}

/**
 * The shader's panel, beside the popover and as tall. A window without the room for both keeps the panel
 * whole, over the popover, which closing it uncovers.
 */
export const shaderBox = (state: BrowserState, { width: w, height: h }: Size) => {
	const { left, top, width: popover, height } = editorBox(state, h)
	const end = w - CONTENT_INSET - 8
	const beside = left + popover + SHADER_PANEL.gap
	const width = Math.min(SHADER_PANEL.width, Math.max(SHADER_PANEL.least, end - beside))
	return { left: Math.max(CONTENT_INSET, Math.min(beside, end - width)), top, width, height }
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

export function cardStyle(n: Node, a: Attrs, size: Size, state: BrowserState | null) {
	const activeTheme = n.style?.themeName
	if (activeTheme === "profileEditor") {
		profileEditorStyle(n, a, size, state)
		return
	}
	if (activeTheme === "downloads") {
		downloadsStyle(n, a, size, state)
		return
	}
	if (activeTheme !== undefined) return

	// Non-Tessera ThemeEditor (`.te-*`) backed by `BarkDesign` styles under `barkThemes.cards`.
	const parent = n.parent
	if (n.tag === "text") {
		const ink = HOVER_INK.find(([name]) => parent?.has(name))?.[1]
		if (ink !== undefined && !parent?.has("chosen") && !parent?.has("selected")) a.hoverColor = ink
		return
	}
	const classes = n.style?.classes ?? []
	const disabled = n.attrs.has("disabled")
	const selected = n.has("selected")
	const states: PrimitiveStateKey[] = []
	if (selected) states.push("selected")
	if (disabled) states.push("disabled")
	let mine = false
	for (const name of classes) {
		const s = TE_CLASS_STYLES.get(name)
		if (s === undefined) continue
		if (!mine && CONTROLS.has(n.tag)) for (const key of BOX) delete a[key]
		mine = true
		Object.assign(
			a,
			resolveStyle(s, { theme: barkThemes.cards, states: states.length ? states : undefined }),
		)
	}
	themeEditor(n, a, size, state)

	if (n.has("icon") && parent) {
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
}

/** Declarative Profile Editor (`barkThemes.profileEditor`). */
function profileEditorStyle(n: Node, a: Attrs, { width: w, height: h }: Size, state: BrowserState | null) {
	const theme = barkThemes.profileEditor
	const parent = n.parent
	const repaint = state ? painter(state) : undefined
	if (n.tag === "text") {
		if (parent?.has("profile-emoji")) a.hoverColor = "ink-accent"
		repaint?.(a)
		return
	}
	const has = (name: string) => n.has(name)
	const t = tsTag(n)
	const p = tsPart(n)

	if (has("icon-picker") && state?.overlay?._tag === "EditProfile") {
		const grids = n.children
			.filter((c) => c.has("icon-grid") || tsTag(c) === "grid")
			.map((c) => c.children.length)
		const box = pickerBox(state.overlay.anchor, grids, { width: w, height: h })
		Object.assign(
			a,
			nativeStyle(
				{
					width: box.width,
					radius: 16,
					padding: PICKER.padding,
				},
				false,
			),
			{
				absolute: "1",
				...resolveStyle(panelStyles.menuPanel),
				left: String(box.left),
				top: String(box.top),
				height: String(box.height),
				panel: "1",
				gap: "0",
				color: "ink-text",
			},
		)
	} else if (t === "stack" && parent?.has("icon-picker")) {
		Object.assign(a, resolveStyle(profileEditorStyles.stack, { theme }))
	} else if (t === "grid" && parent?.has("icon-picker")) {
		Object.assign(a, resolveStyle(profileEditorStyles.grid, { theme }))
	} else if (t === "divider" && parent?.has("icon-picker")) {
		Object.assign(a, resolveStyle(profileEditorStyles.divider, { theme }))
	} else if (t === "textField") {
		Object.assign(a, resolveStyle(profileEditorStyles.textField, { theme }))
	} else if (p === "label" && tsTag(parent) === "textField") {
		Object.assign(a, resolveStyle(profileEditorStyles.textFieldLabel, { theme }))
	} else if (p === "input" && tsTag(parent) === "textField") {
		Object.assign(a, resolveStyle(profileEditorStyles.textFieldInput, { theme }))
	} else if (t === "item") {
		Object.assign(a, resolveStyle(profileEditorStyles.item, { theme }))
	} else if (p === "control" && tsTag(parent) === "item") {
		const chosen = isChosenChoice(n)
		Object.assign(
			a,
			resolveStyle(profileEditorStyles.itemControl, {
				theme,
				states: chosen ? ["selected"] : undefined,
			}),
		)
	} else if (p === "title" && tsPart(parent) === "control") {
		Object.assign(a, resolveStyle(profileEditorStyles.itemTitle, { theme }))
	} else if (p === "profileMark") {
		const inTitle = parent?.parent?.has("icon-picker") === true
		Object.assign(
			a,
			resolveStyle(extensionStyles.profileMark({ place: inTitle ? "pickerTitle" : "pickerChoice" }), {
				theme,
			}),
		)
	} else if (parent && tsPart(parent) === "profileMark") {
		const inTitle = parent.parent?.parent?.has("icon-picker") === true
		const control =
			parent.parent !== undefined &&
			tsTag(parent.parent) === "slot" &&
			tsPart(parent.parent.parent) === "control"
				? parent.parent.parent
				: undefined
		const place = inTitle
			? ("pickerTitle" as const)
			: control !== undefined
				? ("pickerChoice" as const)
				: undefined
		if (place !== undefined && (has("profile-glyph") || has("profile-emoji"))) {
			const chosen = control !== undefined && isChosenChoice(control)
			Object.assign(
				a,
				resolveStyle(
					has("profile-glyph")
						? extensionStyles.profileMarkGlyph({ place })
						: extensionStyles.profileMarkEmoji({ place }),
					{ theme, states: chosen ? ["selected"] : undefined },
				),
			)
		}
	}

	repaint?.(a)
}

function themeEditor(n: Node, a: Attrs, { width: w, height: h }: Size, state: BrowserState | null) {
	const has = (name: string) => n.has(name)
	const get = (name: string) => n.attrs.get(name)
	const parent = n.parent
	const inner = EDITOR.width - 2 * EDITOR.padding
	if (has("te-page-blank") && state) {
		const left = pageLeft(state)
		const top = pageTopOf(state.addressBar, state.windowButtons === "Caption")
		const width = Math.max(1, w - left - CONTENT_INSET)
		const { backdrop } = shownTheme(state)
		const colors = blendedColors(backdrop)
		// A texture shows whole here, with no page over it.
		const plain = textureOf(backdrop) === "Smooth"
		if (plain) {
			delete a.end
			delete a.middle
		}
		const radius = 0.14 * width
		const reach = radius + 2.5 * GLOW.blur
		const fall = Array.from({ length: 9 }, (_, i) => i / 8)
			.map((at) => `${at} ${blurredDisc(radius, GLOW.blur, at * reach).toFixed(3)}`)
			.join(" ")
		Object.assign(
			a,
			nativeStyle(
				{
					width,
					height: Math.max(1, h - top - CONTENT_INSET),
					radius: 10,
					shadow: "page",
				},
				false,
			),
			{
				absolute: "1",
				left: String(left),
				top: String(top),
				clip: "1",
			},
			plain && {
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
		const shader = has("te-shader")
		const box = shader ? shaderBox(state, { width: w, height: h }) : editorBox(state, h)
		Object.assign(
			a,
			nativeStyle(
				{
					background: "palette",
					shadow: "palette",
					width: box.width,
					height: box.height,
					padding: shader ? SHADER_PANEL.padding : EDITOR.padding,
					radius: 20,
					gap: shader ? SHADER_PANEL.between : 0,
				},
				false,
			),
			{
				absolute: "1",
				left: String(box.left),
				top: String(box.top),
				panel: "1",
				...(!shader && { scroll: "1" }),
				shadows: "0 0 0 0.5 #0000001a|#ffffff1f inset",
				color: "ink-text",
			},
		)
	}
	if (has("te-modes")) a.left = String((inner - (3 * 26 + 2 * 6)) / 2)
	if (has("te-pad-buttons")) a.left = String((inner - (3 * 26 + 2 * 10)) / 2)
	if (has("te-handle")) {
		const large = has("primary") || has("active")
		const [side, ring, blur] = large ? [32, 4, 12] : [22, 3, 10]
		const whole = side + 2 * ring
		Object.assign(a, nativeStyle({ width: whole, height: whole, radius: whole / 2 }, false), {
			absolute: "1",
			left: String(inner * Number(get("data-x")) - whole / 2),
			top: String(EDITOR.pad * Number(get("data-y")) - whole / 2),
			fill: "#ffffff",
			after: numberRow(
				"after",
				[ring, ring, ring, ring, null, null, side / 2],
				get("title") ?? "ink-accent",
			),
			shadows: `0 3 ${blur} ${-ring} #00000059`,
			inert: "1",
		})
		delete a.title
	}
	if (has("te-themes")) {
		const places = n.children.length
		const spill = Math.max(0, places * 24 + (places - 1) * 6 - (inner - 2 * (22 + 2))) / 2
		if (spill > 0) a["margin-left"] = a["margin-right"] = String(-spill)
	}
	if (has("te-swatch")) {
		const theme = state?.themes.find((each) => each.id === get("data-theme"))
		if (theme && state) {
			const backdrop = backdropOf(theme, state.appearance)
			Object.assign(a, backdropPaint(backdrop), { flat: "1" })
			if (backdrop.grain > 0 && textureOf(backdrop) === "Smooth")
				a.noise = [grainOpacity(backdrop.grain), 60, averageColor(blendedColors(backdrop))].join(" ")
		}
		if (parent?.has("selected"))
			a.after = numberRow("after", [-3.5, -3.5, -3.5, -3.5, null, null, 15.5], "-", "1.5", "ink-text")
		else a.after = numberRow("after", [0, 0, 0, 0, null, null, 12], "-", "0.5", "#00000024|#ffffff2e")
		if (has("te-import")) {
			delete a.after
			delete a.hoverScale
			Object.assign(a, { fill: "#0000000f|#ffffff17", color: "ink-muted", hoverGroup: "1" })
		}
	}
	if (has("te-texture") && state) {
		const { backdrop } = shownTheme(state)
		// The theme as it is, in each texture and in each shader to start from.
		const shader = get("data-shader")
		const texture = get("data-texture")
		const shown =
			shader !== undefined
				? withShader(backdrop, shader)
				: texture === "Custom"
					? withShader(backdrop, backdrop.shader ?? SHADER_STARTERS[0].shader)
					: isTexture(texture)
						? withTexture(backdrop, texture)
						: undefined
		if (shown) Object.assign(a, backdropPaint(shown), { flat: "1", backdrop: "1" })
		a.after = has("selected")
			? numberRow("after", [-3, -3, -3, -3, null, null, 11], "-", "1.5", "ink-text")
			: numberRow("after", [0, 0, 0, 0, null, null, 8], "-", "0.5", "#00000024|#ffffff2e")
	}
	if (n.tag === "input" && parent?.has("te-wave")) {
		for (const key of ["radius", "grow", "fill", "justify"]) delete a[key]
		Object.assign(a, { width: String(waveWidth()), height: "52", wave: String(waveWidth()) })
	}
	if (n.tag === "input" && parent?.has("te-knob")) {
		for (const key of ["radius", "fill", "justify"]) delete a[key]
		Object.assign(a, resolveStyle(cardStyles.teKnobInput, { theme: barkThemes.cards }), {
			slider: numberRow("slider", [4, 14]),
			sliderTrack: "ink-text@0.14",
			range: get("value") ?? "0",
			min: "0",
			step: "1",
			label: get("aria-label") ?? "",
		})
	}
	if (has("te-dial")) {
		const grain = Number(get("aria-valuenow") ?? "0") / 100
		Object.assign(a, {
			knobGrain: String(grainOpacity(Math.max(grain, 0.4))),
			range: get("aria-valuenow") ?? "0",
			label: "Grain",
			dial: within(n, "te-popover")?.has("dark") ? "dark" : "light",
			focusRing: numberRow("focusRing", [2, 0], "ink-accent"),
		})
	}
}

/** Declarative Downloads Card (`barkThemes.downloads`). */
function downloadsStyle(n: Node, a: Attrs, { width: w, height: h }: Size, state: BrowserState | null) {
	const theme = barkThemes.downloads
	const parent = n.parent
	if (n.tag === "text") {
		if (
			parent?.has("dl-show-all") ||
			(tsTag(parent) === "button" && parent?.parent?.tsStyle === cardStyles.dlPeekFooter)
		)
			a.hoverColor = "ink-text"
		return
	}
	const has = (name: string) => n.has(name)
	const get = (name: string) => n.attrs.get(name)
	const style = (s: ShellStyle) => Object.assign(a, nativeStyle(s, false))
	const overlay = state?.overlay?._tag === "Downloads" ? state.overlay : undefined
	const surface = () => averageColor(blendedColors(shownTheme(state).backdrop)) + "+ink-palette@0.16"
	const card = () =>
		downloadsBox(overlay?.expanded ?? false, 0, state?.sidebarWidth ?? 260, { width: w, height: h })
	const tile = within(n, "dl-tile")

	// Apply declarative BarkDesign styles for `.dl-*` HTML item parts
	for (const name of n.style?.classes ?? []) {
		const s = DL_CLASS_STYLES.get(name)
		if (s !== undefined) Object.assign(a, resolveStyle(s, { theme }))
	}

	if (tsTag(n) === "slot" && get("data-ts-slot") === "anchor" && tsTag(parent) === "popover") {
		Object.assign(a, over)
		return
	}
	if (has("dl-bucket")) {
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
		return
	}
	if (has("icon") && parent?.has("dl-bucket")) {
		a.hidden = "1"
		return
	}
	if (has("dl-card")) {
		const peek =
			get("data-height") !== undefined
				? Number(get("data-height"))
				: 16 + Math.max(1, Math.min(5, state?.downloads.length ?? 0)) * 56 + 40
		const box = downloadsBox(has("big") === true, peek, state?.sidebarWidth ?? 260, {
			width: w,
			height: h,
		})
		style({ shadow: "palette", width: box.width, height: box.height, radius: 16, gap: 0 })
		Object.assign(a, resolveStyle(panelStyles.downloadsPanel), {
			absolute: "1",
			left: String(box.left),
			top: String(box.top),
			panel: "1",
			clip: "1",
			color: "ink-text",
			resize: "320",
		})
		return
	}

	const t = tsTag(n)
	const p = tsPart(n)

	if (n.tsStyle !== undefined) {
		Object.assign(a, resolveStyle(n.tsStyle, { theme }))
	} else if (t === "list") {
		Object.assign(a, resolveStyle(downloadsStyles.list, { theme }))
	} else if (p === "start" && tsTag(parent) === "list") {
		Object.assign(a, resolveStyle(downloadsStyles.listStart, { theme }))
	} else if (t === "grid") {
		Object.assign(a, resolveStyle(downloadsStyles.grid, { theme }))
	} else if (t === "emptyState") {
		Object.assign(a, resolveStyle(downloadsStyles.emptyState, { theme }))
	} else if (has("icon") && tsTag(parent) === "emptyState") {
		Object.assign(a, resolveStyle(downloadsStyles.emptyStateIcon, { theme }))
	} else if (t === "heading") {
		Object.assign(a, resolveStyle(downloadsStyles.heading, { theme }))
	} else if (t === "badge") {
		Object.assign(a, resolveStyle(downloadsStyles.badge, { theme }))
	} else if (t === "spacer") {
		Object.assign(a, { grow: "1" })
	} else if (t === "button") {
		const variant =
			parent?.tsStyle === cardStyles.dlPeekFooter
				? ("ghost" as const)
				: n.attrs.has("data-iconOnly")
					? ("iconOnly" as const)
					: ("secondary" as const)
		Object.assign(a, resolveStyle(downloadsStyles.button({ variant }), { theme }))
	} else if (has("icon") && tsTag(parent) === "button") {
		const variant =
			parent?.parent?.tsStyle === cardStyles.dlPeekFooter
				? ("ghost" as const)
				: parent?.attrs.has("data-iconOnly")
					? ("iconOnly" as const)
					: ("secondary" as const)
		Object.assign(a, resolveStyle(downloadsStyles.buttonIcon({ variant }), { theme }))
	}

	if (has("dl-tile")) a.width = String(tileColumns(card().width).width)
	if (parent?.has("dl-card") && parent.has("big")) Object.assign(a, { enter: "80", enterBy: "6" })
	// The peek's wrapper (`bark.downloadsPeek`) fills the card, so the pointer is on it all over.
	if (has("dl-peek-body")) a.grow = "1"
	if ((parent?.has("dl-card") && parent.has("peek")) || parent?.has("dl-peek-body")) a.still = "1"
	if (has("dl-open")) {
		if (tile) style({ gap: 8, align: "stretch" })
		else style({ layout: "row", gap: 11, expand: true })
		a.shrink = "1"
	}
	if (has("dl-thumb")) {
		const failed = within(n, "failed")?.has("dl-row") || tile?.has("failed")
		if (failed) a.opacity = "0.5"
		if (tile) {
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
			Object.assign(a, over, { width: "40", height: "40", fit: "cover", fitAt: "top", radius: "7" })
		}
	}
	if (has("dl-ring")) {
		const side = tileColumns(card().width).width - 2 * TILE.side
		const size = tile ? TILE.ring : 22
		const waiting = has("indeterminate")
		Object.assign(a, {
			absolute: "1",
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
		if (!parent?.has("active") && !parent?.has("dl-header")) a.reveal = "1"
		if (tile)
			Object.assign(a, {
				pin: numberRow("pin", [null, 14, 14, null]),
				fill: surface(),
				hover: "ink-palette",
				shadows: "0 1 3 0 #0000002e",
			})
	}
	if (has("icon") && parent) {
		const side = GLYPHS.find(([name]) => parent.has(name))?.[1]
		if (side !== undefined) a.width = a.height = side
		if (parent.has("dl-round") || parent.has("dl-show-all")) a.hoverColor = "ink-text"
	}
	if (n.tag === "h2" && parent?.has("dl-header")) style({ size: 17, weight: 700, tracking: -0.255 })
	if (has("dl-grid")) {
		Object.assign(a, resolveStyle(downloadsStyles.grid, { theme }))
	}
}
