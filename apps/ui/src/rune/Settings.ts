/**
 * The Settings sheet (`Settings.ts`, `SyncSettings.ts`), from the `.settings-*` rules: its box, the
 * navigation down its side, and the parts every section is made of (group, card, row, button, segmented
 * control, switch, select, field). Other sheets borrow those parts by class, as they do on the web.
 * These come after the shared recipes in `Panels.ts`, and have the last word on a part they name.
 */
import { backdropOf, type BrowserState } from "@bark/protocol"
import { grainOpacity, shownTheme } from "../theme.ts"
import type { Node } from "./Host.ts"
import { backdropPaint, nativeStyle, type ShellStyle } from "./Styles.ts"

type Size = { width: number; height: number }
type Attributes = Record<string, string>

export const SIDES = ["top", "right", "bottom", "left"] as const
/** What the shared button recipe gives a part that one of these recipes replaces. */
export const BOX = [
	"axis",
	"align",
	"justify",
	"gap",
	"width",
	"height",
	"radius",
	"fill",
	"hover",
	"press",
	"grow",
]

// The sheet's own tokens (`.palette.settings`). `light|dark` is CSS `light-dark()`, `a+b@n` its
// `color-mix`, and `shadows` is a `box-shadow` list, each `x y blur spread colour [inset]`.
// A light theme's cards are white with a little of its palette, which a theme of a stronger tint shows.
const SURFACE = "ink-palette+#ffffff@0.4|ink-palette+#ffffff@0.95"
const DIVIDER = "ink-text@0.09"
/** `.settings-card, .settings-popular, .settings-store`: the one bordered card they all are. */
export const CARD = { fill: SURFACE, border: DIVIDER, shadows: "0 1 2 0 #00000008" } satisfies Attributes
const CONTROL = "ink-palette+#ffffff@0.2|#ffffff1a"
const CONTROL_SHADOW = "0 0 0 1 ink-line;0 1 3 0 #00000014"
/** `.settings-button:hover, .settings-select:hover { background: var(--key) }`, in place of its own. */
const CONTROL_HOVER = { hoverFill: "ink-key" } satisfies Attributes
const SELECTION_RING = (gap: string) => `0 0 0 2 ${gap};0 0 0 4 ink-text`
/** `outline: 2px solid var(--text-muted); outline-offset: 2px`, shown to the keyboard only. */
const FOCUS = "2 2 ink-muted"
/** `box-shadow: 0 0 0 2px var(--accent)` round a field while the caret is in it: `width offset`. */
const FIELD_FOCUS = "2 0"
/**
 * A select's face as Chromium draws `.settings-select`: its padding and the 4 points the control keeps
 * inside it before the label, the room after it, and the middle of the chevron from the end.
 */
const SELECT_FACE = [12, 20, 6] as const

/** `.tile-<tint>`: the two ends of a tile's gradient. */
const TILES = new Map<string, readonly [string, string]>([
	["graphite", ["#9a9aa2", "#5c5c66"]],
	["pink", ["#ff7ab6", "#b65cf0"]],
	["orange", ["#ffbb3d", "#ff6a2b"]],
	["green", ["#4fe07a", "#17a34a"]],
	["indigo", ["#8b7bff", "#3b5bfd"]],
	["cedar", ["#f2a541", "#c2542d"]],
	["blue", ["#5ac8ff", "#1a73e8"]],
	["red", ["#ff7a6b", "#d92d20"]],
	["cyan", ["#6ee7f0", "#0ea5b7"]],
])

const between = (low: number, value: number, high: number) => Math.max(low, Math.min(value, high))

/**
 * The sheet's box in a window of `w` by `h`, and the measures its media queries give: the gutter, the
 * header's height, the navigation's width (icons alone in a narrow window) and the width its rows have,
 * which the container queries ask about.
 */
export const settingsFrame = (w: number, h: number) => {
	const width = Math.max(1, w <= 800 ? w - 24 : Math.min(884, w - 40))
	const height = Math.max(1, h <= 540 ? h - 24 : Math.min(660, h - 48))
	const gutter = w <= 800 ? 18 : between(20, w * 0.03, 32)
	const compact = w <= 700
	const nav = compact ? 68 : between(160, w * 0.23, 204)
	return {
		width,
		height,
		gutter,
		header: h <= 540 ? 56 : 72,
		compact,
		nav,
		content: width - nav - 2 * gutter,
	}
}

const ROW_HEIGHT = 40
const ROW_GAP = 2
/** How many theme cards fit a row: `repeat(auto-fill, minmax(96px, 1fr))` with a 14px gap. */
const themeColumns = (content: number) => Math.max(1, Math.floor((content + 14) / (96 + 14)))

const part = (style: ShellStyle, extra: Attributes = {}): Attributes => ({
	...nativeStyle(style, false),
	...extra,
})

const recipes = new Map<string, Attributes>(
	Object.entries({
		"settings-nav-head": part({ layout: "row", gap: 9, inset: [0, 8, 0, 8] }),
		// `.settings-nav-mark`: the app's mark, white on a tile of its two colours in the theme's hue.
		"settings-nav-mark": part(
			{ width: 34, height: 34, radius: 10, align: "center", justify: "center" },
			{
				linear: "145 amber 0 cedar 0.7",
				shadows: "0 1 0 0 #ffffff59 inset;0 2 6 0 cedar-deep@0.3",
			},
		),
		"settings-title": part({ size: 16, weight: 640, tracking: -0.4 }),
		"settings-sections": part({ gap: ROW_GAP, inset: [0, 0, 12, 0] }),
		"settings-nav-indicator": part(
			{ height: ROW_HEIGHT, radius: 11, background: "card", shadow: "card" },
			{ absolute: "1", left: "0", top: "0", width: "100%", inert: "1" },
		),
		"settings-section": part(
			{ layout: "row", gap: 10, height: ROW_HEIGHT, inset: [0, 8, 0, 8], radius: 11, size: 13.5 },
			// `hot`: the tile in it tilts while the pointer is on the row.
			{ focusRing: "1 1 ink-muted", hot: "1" },
		),
		"settings-section-name": part({}, { shrink: "1" }),
		"settings-nav-profile": part(
			{ layout: "row", gap: 10, padding: 8, radius: 11, size: 13.5, hover: "hover" },
			{ focusRing: FOCUS },
		),
		"settings-nav-profile-icon": part(
			{ width: 28, height: 28, radius: 14, align: "center", justify: "center", size: 14 },
			{ shadows: `0 0 0 1 ${DIVIDER} inset` },
		),
		// A section's glyph on a tile of its colour: `.settings-tile` with a `.tile-<tint>`.
		"settings-tile": part(
			{ width: 28, height: 28, radius: 8, align: "center", justify: "center" },
			{
				color: "#ffffff",
				shadows: "0 1 0 0 #ffffff4d inset;0 -1 0 0 #0000001f inset;0 1 2 0 #0000002e",
			},
		),
		"settings-letter": part({ size: 14, weight: 700 }),
		"settings-panel": part({ expand: true }),
		"settings-panel-head": part({ layout: "row", justify: "between" }),
		"settings-panel-title": part({ size: 22, weight: 650, tracking: -0.55 }),
		"settings-content": part({ expand: true }, { scroll: "1", scrollMargin: "8", scrollBar: "1" }),
		"settings-intro": part({
			margin: [0, 0, 16, 0],
			foreground: "muted",
			size: 13,
			weight: 400,
			leading: 1.5,
		}),
		"settings-group-title": part({ margin: [0, 0, 9, 0], size: 14, weight: 650, tracking: -0.21 }),
		"settings-group-foot": part({ layout: "row", justify: "end", margin: [14, 0, 0, 0] }),
		// `.settings-card`: a bordered card. The border's pixel is in its padding.
		"settings-card": part({ radius: 15, padding: 1 }, CARD),
		"settings-row": part(
			{ layout: "row", gap: 16, margin: [0, 16, 0, 16], inset: [12, 0, 12, 0] },
			{ minHeight: "52" },
		),
		"settings-row-text": part({ gap: 3, expand: true }),
		"settings-row-label": part({ size: 13.5, weight: 500, tracking: -0.135 }),
		"settings-row-detail": part({ foreground: "muted", size: 12.5, weight: 400, leading: 1.4 }),
		"settings-store-detail": part({ foreground: "muted", size: 12.5, weight: 400, leading: 1.4 }),
		"settings-row-control": part({ layout: "row", gap: 10 }),
		"settings-measure": part({ foreground: "muted", size: 12.5, numeric: "tabular" }),
		"settings-range": part({ layout: "row", gap: 8 }),
		// `min-width: 5ch; text-align: right`, in tabular digits of this size.
		"settings-range-value": part(
			{ layout: "row", justify: "end", foreground: "muted", size: 12.5, numeric: "tabular" },
			{ minWidth: "40.5" },
		),
		"settings-status": part({ layout: "row", gap: 5, foreground: "muted", size: 12 }),
		// `.settings-button`, and `.settings-select` with its own padding: a white control under a hairline.
		"settings-button": part(
			{
				layout: "row",
				justify: "center",
				height: 30,
				inset: [0, 12, 0, 12],
				radius: 9,
				foreground: "text",
				size: 12.5,
			},
			{
				fill: CONTROL,
				shadows: CONTROL_SHADOW,
				...CONTROL_HOVER,
				pressScale: "0.96",
				focusRing: FOCUS,
			},
		),
		"settings-icon-button": part(
			{
				layout: "row",
				justify: "center",
				width: 30,
				height: 30,
				radius: 9,
				foreground: "muted",
				hover: "line",
			},
			// `anchor`: its click says where it is, so the menu it opens can start there.
			{ pressScale: "0.96", focusRing: FOCUS, anchor: "1" },
		),
		"settings-segmented": part({ layout: "row", gap: 2, padding: 3, radius: 10, background: "key" }),
		"settings-segment": part(
			{
				layout: "row",
				justify: "center",
				gap: 5,
				height: 26,
				inset: [0, 10, 0, 10],
				radius: 7,
				foreground: "muted",
				size: 12,
			},
			{ hoverGroup: "1", focusRing: FOCUS },
		),
		// `.settings-switch`: a pill whose knob sits at one end, and slides to the other when on.
		"settings-switch": part(
			{ layout: "row", width: 36, height: 21, radius: 10.5, padding: 2 },
			{ fill: "#00000029|#ffffff2e", focusRing: FOCUS },
		),
		"settings-switch-knob": part(
			{ width: 17, height: 17, radius: 8.5 },
			{ fill: "#ffffff", shadows: "0 1 2 0 #00000040" },
		),
		"settings-theme-pick": part({ gap: 6, radius: 9, foreground: "text" }, { focusRing: FOCUS }),
		// `.settings-theme-pick:hover .settings-theme-swatch`: a little larger under the pointer.
		"settings-theme-swatch": part(
			{ radius: 9 },
			{ ring: "#00000024|#ffffff2e", ringWidth: "0.5", hoverScale: "1.03" },
		),
		"settings-theme-name": part({ size: 12 }, { shrink: "1" }),
		// `.settings-theme-delete`: shown while the pointer is on its card.
		"settings-theme-delete": part(
			{ width: 20, height: 20, radius: 10, align: "center", justify: "center" },
			{ pin: "- 4 4 -", fill: "#00000094", color: "#ffffff", reveal: "1" },
		),
		"settings-profile-icon": part(
			{
				width: 32,
				height: 32,
				radius: 9,
				align: "center",
				justify: "center",
				background: "card",
				shadow: "card",
				size: 16,
			},
			{},
		),
		// `.settings-store-field`: a field in the key colour, ringed in the accent while it has the caret.
		"settings-store-field": part(
			{
				layout: "row",
				gap: 8,
				margin: [14, 0, 0, 0],
				inset: [4, 4, 4, 12],
				radius: 11,
				foreground: "muted",
			},
			{ fill: "ink-key", focusRing: FIELD_FOCUS },
		),
		"settings-store-note": part({ margin: [8, 2, 0, 2], foreground: "muted", size: 12 }),
		// `padding: 20px 16px` inside a dashed border, whose pixel is in the padding here.
		"settings-empty": part(
			{ inset: [21, 17, 21, 17], radius: 14, align: "center", foreground: "muted", size: 13 },
			{ dash: "1 ink-text@0.2 4 3" },
		),
		"settings-confirm": part({ layout: "row", gap: 4 }),
		// `.settings-window`: a small window in the theme, with the address field where the choice puts it.
		"settings-window": part({ height: 54, radius: 9 }),
		"settings-window-page": part(
			{ radius: 4 },
			{ fill: "surface", shadows: `0 1 3 0 #0000001f;0 0 0 1 ${DIVIDER} inset` },
		),
		"settings-window-tabs": part(
			{ width: 16, height: 3, radius: 1.5 },
			{
				fill: "ink-muted",
				opacity: "0.55",
				shadows: "0 7 0 0 ink-muted;0 14 0 0 ink-muted;0 21 0 0 ink-muted",
			},
		),
		"settings-window-address": part({ height: 5, radius: 2.5 }, { fill: "ink-text", opacity: "0.76" }),
		// The app icon picker: the chosen one in a row, then every icon under a rule.
		"settings-app-icons": part({ inset: [11, 8, 10, 8] }, { ruleTop: "ink-line", gap: "2" }),
		"settings-app-icon": part({
			layout: "column",
			align: "center",
			gap: 5,
			inset: [8, 2, 6, 2],
			radius: 10,
			foreground: "muted",
			hover: "hover",
		}),
		"settings-app-icon-picture": part({ width: 52, height: 52 }),
		// `right: -1px; bottom: -1px` of the picture, ringed in the sheet's own colour.
		"settings-app-icon-check": part(
			{
				background: "text",
				foreground: "palette",
				width: 18,
				height: 18,
				radius: 9,
				align: "center",
				justify: "center",
			},
			{ absolute: "1", left: "35", top: "35", shadows: "0 0 0 2 ink-palette", order: "1" },
		),
		// `white-space: nowrap` with nothing cutting it: a long name runs past the button's sides.
		"settings-app-icon-name": part({ size: 11.5, margin: [0, -8, 0, -8] }),
		"settings-app-icon-hero": part({ width: 64, height: 64, margin: [-4, 0, -4, 0] }),
	}),
)

/** `background: var(--backdrop)`: the theme's gradient alone, at this share of its strength. */
const themed = (backdrop: Parameters<typeof backdropPaint>[0], strength = 1): Attributes => ({
	...backdropPaint(backdrop),
	flat: "1",
	backdrop: String(strength),
})

/** A select's choices, and the one it shows. */
const choicesOf = (select: Node) => {
	const options = select.children.filter((child) => child.tag === "option")
	const value = select.attrs.get("value")
	return { options, chosen: options.find((option) => option.attrs.get("value") === value) ?? options[0] }
}

/** Whether a row's control is a segmented one, which the narrow layouts wrap under its label. */
const segmentedRow = (row: Node | undefined) =>
	row?.children.some(
		(child) =>
			child.has("settings-row-control") && child.children.some((c) => c.has("settings-segmented")),
	) === true

/**
 * What a part of the Settings sheet looks like. `a` already holds what `Panels.ts` gave it. A radius
 * is the CSS one: the host draws every part's corner as the web's squircle (`paint.rs`).
 */
export function settingsStyle(
	n: Node,
	a: Attributes,
	{ width: w, height: h }: Size,
	state: BrowserState | null,
) {
	const classes = n.style?.classes ?? []
	const has = (name: string) => classes.includes(name)
	const inside = (name: string) => n.parent?.has(name) === true
	const set = (extra: Attributes) => Object.assign(a, extra)
	const style = (s: ShellStyle) => set(nativeStyle(s, false))
	const unpad = () => {
		for (const side of SIDES) delete a["padding-" + side]
	}
	if (n.tag === "text") {
		if (inside("settings-intro") || inside("settings-store-note") || inside("settings-empty"))
			a.wrap = "1"
		if (inside("settings-row-label") || inside("settings-row-detail") || inside("settings-store-detail"))
			a.wrap = "1"
		// `text-wrap: pretty`: the last word of what a row or a page says is not left alone on a line.
		if (inside("settings-intro") || inside("settings-row-detail") || inside("settings-store-detail"))
			a.pretty = "wrap"
		if (inside("settings-empty")) a.centerText = "1"
		// `.settings-segment:hover { color: var(--text) }`: its label brightens under the pointer.
		if (inside("settings-segment") && !inside("selected")) a.hoverColor = "ink-text"
		return
	}
	const frame = settingsFrame(w, h)
	// `@container (width < 520px)` and `(width < 400px)` on the rows' column.
	const tight = frame.content < 520
	const cramped = frame.content < 400

	if (n.tag === "select") {
		const { options, chosen } = choicesOf(n)
		for (const key of BOX) delete a[key]
		unpad()
		// As wide as its longest choice, as a `<select>` is. Open, its choices float over the sheet.
		style({ height: 30, radius: 9, foreground: "text", size: 12.5 })
		set({
			fill: CONTROL,
			shadows: CONTROL_SHADOW,
			...CONTROL_HOVER,
			pressScale: "0.96",
			focusRing: FOCUS,
			select: SELECT_FACE.join(" "),
			chosen: chosen?.label() ?? "",
			sizer: options.map((option) => option.label()).join("\n"),
		})
		if (n.attrs.has("expanded")) a.expanded = "1"
		return
	}
	if (n.tag === "option" && n.parent) {
		const selected = choicesOf(n.parent).chosen === n
		for (const key of BOX) delete a[key]
		unpad()
		// Closed, the select draws the chosen one itself. Open, each is a row of its menu (`.bark-menu-row`).
		if (n.parent.attrs.has("expanded")) {
			style({
				layout: "row",
				height: 28,
				inset: [0, 8, 0, 26],
				radius: 7,
				foreground: "text",
				size: 13,
			})
			set({ check: selected ? "1" : "0" })
		} else if (!selected) a.hidden = "1"
		set({ option: "1", label: n.label() })
		return
	}

	const named = classes.filter((name) => recipes.has(name))
	if (n.tag === "button" && named.length) {
		for (const key of BOX) delete a[key]
		unpad()
	}
	for (const name of named) Object.assign(a, recipes.get(name))

	if (has("palette") && has("settings")) {
		unpad()
		style({ layout: "row", align: "stretch", width: frame.width, height: frame.height, radius: 22 })
		style({ background: "palette", shadow: "palette" })
		set({
			panel: "1",
			clip: "1",
			gap: "0",
			absolute: "1",
			left: String((w - frame.width) / 2),
			top: String((h - frame.height) / 2),
		})
	}

	// The navigation: a wash of the theme, the sections, and the profile at its foot.
	if (has("settings-nav")) {
		// `border-right` is the last pixel of its box, so its rows end a pixel before the padding does.
		style({ width: frame.nav, inset: [0, 13, 12, 12] })
		set({ scroll: "1", scrollBar: "1" })
		if (state) {
			const { backdrop } = shownTheme(state)
			// `.settings-nav::after` lays the noise in 120px tiles, finer than the window's.
			set({ ...themed(backdrop, 0.4), grain: String(grainOpacity(backdrop.grain)), grainTile: "120" })
		}
	}
	// `.settings-nav { border-right }`, drawn from the panel beside it, over the navigation's wash.
	if (has("settings-panel")) a.before = `-1 0 - 0 1 - - ${DIVIDER}`
	if (has("settings-nav-head")) {
		a.height = String(frame.header)
		if (frame.compact) style({ justify: "center", inset: [0, 0, 0, 0] })
	}
	if (has("mark") && inside("settings-nav-mark")) set({ width: "24", height: "24", color: "#ffffff" })
	if (frame.compact && (has("settings-title") || has("settings-section-name"))) a.hidden = "1"
	if (has("settings-nav-indicator")) {
		const index = Number(n.attrs.get("data-at") ?? 0)
		set({ shift: "0 " + index * (ROW_HEIGHT + ROW_GAP), shiftMs: "230" })
	}
	if (has("settings-section")) {
		// The indicator behind the chosen one is its fill. The others light up under the pointer.
		delete a.fill
		if (!has("selected")) a.hover = "ink-hover"
		if (frame.compact) style({ justify: "center", inset: [0, 0, 0, 0] })
	}
	if (has("settings-nav-profile")) {
		const sections = n.parent?.children.find((child) => child.has("settings-sections"))
		const rows = sections?.children.filter((child) => child.has("settings-section")).length ?? 0
		const above = frame.header + rows * ROW_HEIGHT + Math.max(0, rows - 1) * ROW_GAP + 12
		// `margin-top: auto`: at the foot of the column while the sections leave room above it.
		a["margin-top"] = String(Math.max(0, frame.height - above - 44 - 12))
		if (frame.compact) style({ justify: "center", inset: [8, 0, 8, 0] })
	}
	// Only the profile's header and the icon picker draw its glyph in the accent.
	if (has("profile-glyph") && (inside("settings-nav-profile-icon") || inside("settings-profile-icon")))
		a.color = "ink-text"
	if (has("settings-nav-profile-icon") && state) set(themed(shownTheme(state).backdrop))
	// `.profile-emoji { font-size: 14px; line-height: 1 }`, whatever the tile it is on sets.
	if (has("profile-emoji") && (inside("settings-nav-profile-icon") || inside("settings-profile-icon")))
		style({ size: 14, leading: 1 })

	if (has("settings-tile")) {
		const tint = classes.find((name) => name.startsWith("tile-"))?.slice(5)
		const [from, to] = TILES.get(tint ?? "") ?? ["#9a9aa2", "#5c5c66"]
		a.linear = `160 ${from} 0 ${to} 1`
		if (has("large")) style({ width: 44, height: 44, radius: 12 })
		else if (n.parent?.has("settings-extension")) style({ width: 32, height: 32 })
		// `.settings-section:hover .settings-tile, .settings-section.selected .settings-tile`: a little
		// larger, and tilted.
		if (inside("settings-section")) {
			set(inside("selected") ? { turn: "-4", scale: "1.06" } : { turn: "0", scale: "1" })
			a.hotPose = "1.06 -4"
		}
	}
	if (has("icon") && inside("settings-tile")) {
		a.color = "#ffffff"
		if (n.parent?.has("large")) set({ width: "24", height: "24" })
	}

	if (has("settings-panel-head")) {
		a.height = String(frame.header)
		style({ inset: [0, frame.gutter - 6, 0, frame.gutter] })
	}
	if (has("settings-content")) style({ inset: [2, frame.gutter, 28, frame.gutter] })

	// `.settings-group + .settings-group`, `.settings-group + .settings-intro`: air between two groups.
	const before = n.parent?.children[n.parent.children.indexOf(n) - 1]
	if ((has("settings-group") || has("settings-intro")) && before?.has("settings-group"))
		a["margin-top"] = "24"
	if (has("settings-intro") && before?.has("settings-group-title")) style({ margin: [-4, 0, 12, 0] })

	if (has("settings-row")) {
		// `.settings-row + .settings-row`: a rule between two rows, on a pixel of its own.
		if (before?.has("settings-row")) set({ ruleTop: DIVIDER, "padding-top": "13" })
		if (has("settings-app-icon-chosen")) a.minHeight = "84"
		if (has("settings-search-template")) style({ layout: "column", align: "stretch", gap: 0 })
		const segmented = segmentedRow(n)
		if (cramped || (tight && (segmented || has("settings-extension")))) a.flexWrap = "1"
		if (tight && segmented) a.gap = "10"
	}
	if (has("settings-row-text") && inside("settings-row")) {
		// `flex-basis` where the row wraps: the label keeps this much before the control goes under it.
		if (cramped) a.minWidth = "120"
		else if (tight && segmentedRow(n.parent)) a.minWidth = "152"
	}
	if (cramped && (has("settings-row-control") || has("settings-segmented")))
		set({ flexWrap: "1", shrink: "1" })
	if (has("icon") && inside("settings-status")) set({ width: "14", height: "14", color: "ink-accent" })

	if (has("settings-button")) {
		if (has("primary")) {
			set({ fill: "ink-text", color: "ink-palette", hoverFill: "ink-text+ink-palette@0.86" })
			delete a.shadows
		}
		if (has("destructive")) a.color = "#b32922|#ff9685"
		if (has("quiet")) {
			a.color = "ink-muted"
			delete a.fill
			delete a.shadows
		}
		if (has("danger")) {
			set({ fill: "#bf3029", color: "#ffffff", hoverFill: "#a3211b" })
			delete a.shadows
		}
		if (n.attrs.has("disabled")) {
			a.opacity = "0.46"
			delete a.hoverFill
			delete a.pressScale
		}
	}
	if (has("icon") && inside("settings-icon-button")) a.hoverColor = "ink-text"
	if (has("settings-segment")) {
		if (inside("settings-previews")) {
			// The layout picker: the same radios, each a picture over its name.
			unpad()
			delete a.height
			delete a.fill
			style({ layout: "column", align: "center", gap: 8 })
			a.color = has("selected") ? "ink-text" : "ink-muted"
		} else if (has("selected")) style({ background: "card", shadow: "card", foreground: "text" })
		else delete a.fill
	}
	if (has("icon") && inside("settings-segment")) {
		set({ width: "14", height: "14", color: inside("selected") ? "ink-text" : "ink-muted" })
		// `.settings-segment:hover { color: var(--text) }` reaches its glyph as it does its label.
		if (!inside("selected")) a.hoverColor = "ink-text"
	}
	if (has("settings-previews")) {
		style({ gap: 14, padding: 4 })
		delete a.fill
	}
	if (has("settings-window")) {
		a.width = String(tight ? 74 : 86)
		// The chosen one is ringed. The others keep the hairline, which lies over the theme's picture.
		if (n.parent?.has("selected")) a.shadows = SELECTION_RING(SURFACE)
		else {
			a.after = `0 0 0 0 - - 9 #00000000 1 ${DIVIDER}`
			// `.settings-segment:hover .settings-window { box-shadow: 0 0 0 2px var(--line) }`.
			a.groupBox = "-2 -2 -2 -2 - - 11 #00000000 2 ink-line"
		}
		if (state) set(themed(shownTheme(state).backdrop))
	}
	const preview = n.parent?.has("settings-window") ? n.parent : undefined
	if (preview) {
		const width = tight ? 74 : 86
		const unified = preview.has("layout-Unified")
		const at = (left: number, top: number, wide: number, tall?: number) => {
			set({
				absolute: "1",
				left: String(preview.has("sidebar-right") ? width - left - wide : left),
				top: String(top),
				width: String(wide),
			})
			if (tall !== undefined) a.height = String(tall)
		}
		if (has("settings-window-page")) at(26, unified ? 15 : 4, width - 30, unified ? 35 : 46)
		if (has("settings-window-tabs")) at(5, 17, 16)
		if (has("settings-window-address")) {
			if (preview.has("layout-Sidebar")) at(4, 8, 18)
			else if (unified) at(20, 5, width - 40)
			else at(32, 8, width - 42)
		}
	}

	if (has("settings-switch")) {
		if (n.attrs.get("aria-checked") === "true") set({ fill: "ink-accent+ink-text@0.8", justify: "end" })
		if (n.attrs.has("disabled")) a.opacity = "0.5"
	}
	if (has("settings-switch-knob") && n.parent?.attrs.get("aria-checked") === "true") a.fill = "ink-palette"

	// Appearance: the themes, a card each, as many to a row as fit.
	if (has("settings-themes")) set({ columns: String(themeColumns(frame.content)), gap: "14" })
	if (has("settings-theme")) {
		a.hoverGroup = "1"
		// The grid's rows are 16 apart and its columns 14.
		const index = n.parent?.children.indexOf(n) ?? 0
		if (index >= themeColumns(frame.content)) a["margin-top"] = "2"
		delete a.fill
		// A column of the grid is as wide as the others whatever its name is.
		a.shrink = "1"
	}
	if (has("settings-theme-pick")) {
		delete a.fill
		a.shrink = "1"
	}
	if (has("settings-theme-swatch")) {
		const columns = themeColumns(frame.content)
		// `aspect-ratio: 16 / 10` of the column it fills.
		a.height = String(((frame.content - (columns - 1) * 14) / columns) * 0.625)
		const theme = state?.themes.find((each) => each.id === n.attrs.get("data-theme"))
		if (theme && state) set(themed(backdropOf(theme, state.appearance)))
		// The chosen one is ringed. The others keep a hairline, which lies over the theme's picture.
		if (n.parent?.parent?.has("selected")) a.shadows = SELECTION_RING("ink-palette")
		else a.after = `0 0 0 0 - - 9 #00000000 0.5 #00000024|#ffffff2e`
	}
	if (has("icon") && inside("settings-theme-delete")) set({ width: "12", height: "12", color: "#ffffff" })

	if (has("settings-profile-icon")) {
		const theme = state?.themes.find((each) => each.id === n.attrs.get("data-theme"))
		if (theme && state) set(themed(backdropOf(theme, state.appearance)))
	}
	if (has("settings-profile-name")) {
		// `width: 100%; margin: -3px -6px; padding: 3px 6px`: the name keeps its place in a box that starts
		// 6 before it, and is as wide as its column, so it ends 6 before the column does.
		unpad()
		delete a.fill
		delete a.grow
		// One line of 13 point text at the sheet's 1.3, in its padding.
		style({
			height: 13 * 1.3 + 6,
			margin: [-3, 6, -3, -6],
			inset: [3, 6, 3, 6],
			radius: 6,
			size: 13,
			weight: 500,
		})
		set({ hover: "ink-key", focusRing: FIELD_FOCUS, focusFill: "ink-card" })
	}

	if (has("settings-store-field") && inside("settings-search-template")) delete a["margin-top"]
	if (n.tag === "input" && inside("settings-store-field")) {
		unpad()
		delete a.fill
		// A field's own `padding: 1px 2px`, and its one line in the middle of its height.
		style({ height: 28, inset: [5.55, 2, 5.55, 2], size: 13, expand: true })
		// `input::placeholder { color: var(--text-muted) }`.
		a.placeholderInk = "ink-muted"
	}
	if (has("settings-store-note")) {
		if (has("tone-error")) a.color = "#c4321f|#ff7a66"
		if (has("tone-ready") || has("tone-done")) a.color = "#17803d|#4fe07a"
	}
	if (n.tag === "input" && inside("settings-range")) {
		// A range input as Chromium draws one under `accent-color`: 16 tall, an 8 point track.
		delete a.grow
		delete a.radius
		set({ width: "140", height: "16", slider: "8 16" })
		// Chromium's greys, in the theme's ink on its palette, and fainter while it is disabled, under the
		// rule's `opacity`.
		delete a.opacity
		if (n.attrs.has("disabled"))
			set({
				sliderFade: "0.4",
				sliderFill: "ink-text+ink-palette@0.22|ink-text+ink-palette@0.42",
				sliderTrack: "ink-text+ink-palette@0.02|ink-text+ink-palette@0.12",
				sliderEdge: "ink-text+ink-palette@0.18|ink-text+ink-palette@0.32",
			})
		else
			set({
				sliderTrack: "ink-text+ink-palette@0.07|ink-text+ink-palette@0.14",
				sliderEdge: "ink-text+ink-palette@0.32|ink-text+ink-palette@0.48",
			})
	}

	if (has("settings-app-icon")) {
		delete a.fill
		// A column of the grid is as wide as the others whatever its name is.
		a.shrink = "1"
		if (has("selected")) a.color = "ink-text"
	}
	// `repeat(auto-fill, minmax(72px, 1fr))` in the card, inside its border and the grid's own padding.
	if (has("settings-app-icons")) a.columns = String(Math.max(1, Math.floor((frame.content - 16) / 74)))
	// `.settings-app-icon.selected .settings-app-icon-picture::after`: the two rings round the chosen one.
	if (has("settings-app-icon-picture") && inside("selected"))
		set({
			before: `0 0 0 0 - - 15 #00000000 2 ink-text`,
			after: `2 2 2 2 - - 13 #00000000 2 ink-palette`,
		})
	if (n.tag === "img" && inside("settings-app-icon-picture")) set({ width: "52", height: "52" })
	if (has("icon") && inside("settings-app-icon-check"))
		set({ width: "11", height: "11", color: "ink-palette" })
}
