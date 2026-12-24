import {
	type Backdrop,
	backdropOf,
	type BrowserState,
	DEFAULT_THEME_ID,
	hexOfHsl,
	hslOfHex,
} from "@bark/protocol"
import { INTRO_BEATS } from "../introBeats.ts"
import { shownTheme, themeTokens } from "../theme.ts"
import type { Node } from "./Host.ts"
import { backdropPaint, themePaint } from "./Styles.ts"

const beats = Object.fromEntries(Object.entries(INTRO_BEATS).map(([k, v]) => [k, String(v)]))

const SHORT = 720
const TIGHT = 560
const OUTSET = 2

/** At narrow widths give the form the entire window before the preview can crowd it. */
export const welcomeGeometry = (w: number, h: number) => {
	const panel = w < 720 ? w : Math.max(414, Math.round(w / 2))
	const logo = h <= TIGHT ? 36 : 56
	return {
		panel,
		logo,
		content: Math.max(1, Math.min(416, panel - (panel < 460 ? 48 : 72))),
		room: Math.max(0, h - logo - (h <= TIGHT ? 64 : 104)),
	}
}

const alpha = (hex: string, a: number) =>
	hex +
	Math.round(a * 255)
		.toString(16)
		.padStart(2, "0")
/** `top` laid over `base` at `a`, as one opaque colour. */
const over = (base: string, top: string, a: number) =>
	"#" +
	[1, 3, 5]
		.map((i) =>
			Math.round(
				Number.parseInt(base.slice(i, i + 2), 16) * (1 - a) +
					Number.parseInt(top.slice(i, i + 2), 16) * a,
			)
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")

/** Use the same readable stops as the browser and lift their hue into the illuminated ribbon. */
const ribbonColor = (color: string) => {
	const hsl = hslOfHex(color)
	return hexOfHsl({ ...hsl, s: Math.min(0.88, hsl.s * 1.35), l: 0.61 })
}

const paints = (backdrop: Backdrop, original: boolean) => {
	const { colors, light, text, accent } = themeTokens(backdrop)
	const dark = !light
	const base = dark ? "#161413" : "#f6eee4"
	const start = colors[0] ?? base
	const end = colors.at(-1) ?? start
	const neutral = dark ? "#101014" : "#fffcfa"
	const ink = original ? (dark ? "#fbf7f2" : "#1c1c1e") : hexOfHsl(text)
	const action = original ? ink : over(ink, hexOfHsl(accent), 0.36)
	return {
		ink,
		dark,
		action,
		paper: original ? base : over(neutral, start, dark ? 0.66 : 0.46),
		paperEnd: original ? base : over(neutral, end, dark ? 0.82 : 0.61),
		ribbon: original ? undefined : ([ribbonColor(start), ribbonColor(end)] as const),
		muted: alpha(ink, 0.76),
		veil: alpha(ink, 0.08),
		veilStrong: alpha(ink, 0.13),
		card: dark ? "#ffffff17" : "#ffffffb3",
		cardEdge: dark ? "#ffffff1f" : "#1c1c1e17",
	}
}

// All parts in a commit share one palette, including the contrast calculation.
const palettes = new WeakMap<Backdrop, ReturnType<typeof paints>>()
const paletteFor = (state: BrowserState | null) => {
	const { theme, backdrop } = shownTheme(state)
	const cached = palettes.get(backdrop)
	if (cached) return cached
	const palette = paints(backdrop, theme.id === DEFAULT_THEME_ID)
	palettes.set(backdrop, palette)
	return palette
}

/** What each kind of row is coloured by, `--ob-from` and `--ob-to`. */
const PART_COLORS: ReadonlyArray<readonly [part: string, from: string, to: string]> = [
	["ob-part-tabs", "#c2542d", "#f2a541"],
	["ob-part-signins", "#2f8f7b", "#8fd0a2"],
	["ob-part-extensions", "#5867d8", "#a48df0"],
	["ob-part-usage", "#4a7fb5", "#8cc4e8"],
	["ob-part-bookmarks", "#4285f4", "#34a853"],
	["ob-part-profile", "#4285f4", "#34a853"],
	["ob-part-history", "#2f8f7b", "#8fd0a2"],
]

/** The space above each thing on a step, and above it in a short window. */
const ABOVE: ReadonlyMap<string, readonly [roomy: number, short: number]> = new Map([
	["ob-parts", [24, 18]],
	["ob-note", [14, 14]],
	["ob-privacy", [24, 16]],
	["ob-progress", [28, 28]],
	["ob-problems", [18, 18]],
	["ob-theme-name", [12, 10]],
	["ob-swatches", [24, 16]],
	["ob-footer", [28, 22]],
])
const BUTTON = 46

/** What text takes from the part it is in. */
const INHERITED = [
	"color",
	"size",
	"weight",
	"tracking",
	"leading",
	"numeric",
	"family",
	"centerText",
	"wrap",
]

// These nodes share their semantics and handlers with the normal onboarding program.
// Rune animates the cover and the keyed step. No frame updates cross the JS bridge.
export function welcomeStyle(
	n: Node,
	a: Record<string, string>,
	w: number,
	h: number,
	state: BrowserState | null,
) {
	const parent = n.parent
	const has = (name: string) => n.has(name)
	const { content, panel, logo, room } = welcomeGeometry(w, h)
	if (has("intro")) {
		// The intro may still be mounted during its exit. A replacement overlay
		// owns the entire surface, including its pointer targets.
		const phase = n.attrs.get("data-phase")
		if (
			(state?.overlay && state.overlay._tag !== "Intro") ||
			(phase === "Opening" && n.item?.attrs.hidden)
		)
			a.hidden = "1"
		if (phase === "Onboarding" || phase === "Returning") {
			const { ribbon, ink } = paletteFor(state)
			a.markInk = ink
			if (ribbon) [a.ribbonStart, a.ribbonEnd] = ribbon
		}
		Object.assign(a, beats, {
			phase,
			width: String(Math.round(w)),
			height: String(Math.round(h)),
			tour: has("tour") ? "1" : "0",
		})
		return true
	}
	const kind = n.style?.classes.find((c) => c === "ob" || c.startsWith("ob-"))
	if (!kind && !parent?.item?.attrs.welcome) return false
	const { dark, ink, action, paper, paperEnd, muted, veil, veilStrong, card, cardEdge } = paletteFor(state)
	a.welcome = dark ? "dark" : "1"

	const short = h <= SHORT
	const tight = h <= TIGHT
	const set = (attrs: Record<string, string | number>) => {
		for (const [name, value] of Object.entries(attrs)) a[name] = String(value)
	}
	const type = (size: number, weight: number, color: string) => set({ size, weight, color })
	const center = () => set({ align: "center", justify: "center" })
	const box = (size: number, radius: number) => set({ width: size, height: size, radius })
	const edge = (color: string, width = 0.5) => set({ ring: color, ringWidth: width })
	const pressed = () => n.attrs.get("aria-pressed") === "true" || n.attrs.get("aria-checked") === "true"
	// Nested labels inherit the selected theme’s ink.
	a.color = ink

	const step = parent?.has("ob-step") ? parent : undefined
	if (step && kind) {
		// Not `rise`, which the main window's recipes use for a margin that follows the window's height.
		a.stagger = String(Math.min(4, step.children.indexOf(n)))
		const gap = ABOVE.get(kind)
		if (gap) a["margin-top"] = String(gap[short ? 1 : 0])

		if (tight && kind === "ob-note" && !step.parent?.has("ob-welcome")) a.hidden = "1"
	}

	if (kind === "ob-invitation")
		set({
			absolute: 1,
			left: 0,
			top: 0,
			width: w,
			height: h,
			align: "center",
			justify: "center",
			gap: 32,
		})
	if (kind === "ob-headline") {
		const size = Math.max(32, Math.min(84, w * 0.049))
		type(size, 750, "#ffffff")
		set({ tracking: -size * 0.04 })
	}
	if (kind === "ob-next") {
		type(30, 600, "#19171b")
		set({
			width: 82,
			height: 52,
			fill: "#ffffff",
			radius: 26,
			hover: "#00000015",
			label: "Continue to setup",
		})
		center()
	}
	if (kind === "ob-layer")
		set({
			absolute: 1,
			left: 0,
			top: 0,
			width: panel,
			height: h,
			fill: paper,
			fillEnd: paperEnd,
			align: "center",
			justify: "center",
		})
	if (kind === "ob-logo") box(logo, 0)
	if (kind === "ob")
		set({
			width: content + 2 * OUTSET,
			align: "center",
			gap: tight ? 8 : 20,
			"padding-bottom": tight ? 12 : 18,
		})
	if (kind === "ob-step") {
		// What a step lists gives way in a short window: it scrolls, and the buttons stay put.
		set({ align: "center", gap: 0, width: content + 2 * OUTSET, maxHeight: Math.round(room) })
		if (parent?.has("ob-welcome")) a.welcomeDelay = "1"
	}
	if (kind === "ob-title") {
		const size = tight ? 24 : short ? 29 : 34
		type(size, 740, ink)
		set({
			tracking: -0.035 * size,
			leading: 1.1,
			centerText: 1,
			wrap: 1,
			width: content,
			align: "center",
		})
	}
	if (kind === "ob-detail") {
		const skipped = has("ob-skipped")
		type(skipped ? 13 : tight ? 14 : 15, 450, muted)
		// Keep the two sentences above the picker on separate, balanced lines.
		const measure = step?.parent?.has("ob-theme") ? 240 : 328
		set({ leading: 1.45, centerText: 1, wrap: 1, width: Math.min(measure, content), align: "center" })
		a["margin-top"] = String(skipped ? 4 : tight ? 6 : 10)
	}
	if (kind === "ob-privacy") {
		set({
			width: content,
			radius: 14,
			fill: card,
			align: "center",
			"padding-bottom": tight ? 12 : 18,
			scroll: 1,
			shrink: 1,
		})
		edge(cardEdge)
	}
	if (kind === "ob-divider") set({ width: content - 40, height: 1, fill: veilStrong })
	if (kind === "ob-parts" && has("ob-usage")) set({ width: content })
	else if (kind === "ob-parts") {
		// Room for the rows' hairline and shadow, which the scrolling would clip.
		set({ gap: 8, width: content + 2 * OUTSET, scroll: 1, shrink: 1 })
		for (const side of ["top", "right", "bottom", "left"]) a[`padding-${side}`] = String(OUTSET)
	}
	if (kind === "ob-part") {
		const on = pressed()
		set({ axis: "row", align: "center", gap: 12, minHeight: tight ? 52 : 60, radius: 16, width: content })
		set({
			"padding-top": tight ? 7 : 11,
			"padding-right": 14,
			"padding-bottom": tight ? 7 : 11,
			"padding-left": 12,
		})
		set({ fill: card, checked: on ? 1 : 0, opacity: on ? 1 : 0.9 })
		if (has("ob-part-usage"))
			set({
				fill: "#00000000",
				"padding-left": 20,
				"padding-right": 20,
				"padding-top": tight ? 12 : 18,
				"padding-bottom": tight ? 12 : 16,
			})
		else edge(cardEdge)
		a.label = n.children.find((c) => c.has("ob-part-text"))?.children[0]?.label() ?? n.label()
		// While its things are brought over, a row is only a line of the list.
		if (parent?.has("importing")) a.still = "1"
	}
	if (kind === "ob-part-swatch") {
		if (parent?.has("ob-part-usage")) a.hidden = "1"
		const [, from, to] = PART_COLORS.find(([part]) => parent?.has(part)) ?? PART_COLORS[0] ?? []
		box(36, 11)
		center()
		a.color = "#ffffff"
		// Under a quarter of black, as the import sheet has them; left behind, the colour drains to grey.
		const shade = (hex: string) => {
			const dimmed = over(hex, "#000000", 0.28)
			return parent?.item?.attrs.checked === "0" ? over(dimmed, "#666360", 0.82) : dimmed
		}
		if (n.has("own-icon")) {
			// As in the import sheet: the icon's own shape and colours, its clear edge outside the swatch's place.
			box(44, 0)
			for (const side of ["left", "right", "top", "bottom"]) a[`margin-${side}`] = "-4"
		} else if (from && to) a.wash = shade(to) + " " + shade(from)
	}
	if (kind === "ob-part-text") set({ grow: 1, shrink: 1, gap: parent?.has("ob-part-usage") ? 7 : 2 })
	if (kind === "ob-part-title") {
		// A long name takes a second line. Only the line under it is cut short.
		type(14, 650, ink)
		a.wrap = "1"
		if (parent?.parent?.has("ob-part-usage")) a["padding-right"] = "44"
	}
	if (kind === "ob-part-meta") {
		type(12.5, 500, muted)
		// The welcome says what is shared in full. A count that does not fit is cut short.
		if (parent?.parent?.has("ob-part-usage")) set({ wrap: 1, leading: 1.46, size: 13 })
	}
	if (kind === "ob-tiles") set({ axis: "row", align: "center", gap: 4 })
	if (kind === "ob-tile") {
		// Favicons are drawn for a light page, so their tiles stay light on dark paper.
		box(24, 7)
		center()
		set({ fill: dark ? "#f3efea" : "#ffffff", color: "#1c1c1e" })
		edge("#0000001f")
	}
	if (kind === "ob-tile-letter") {
		// A profile's letter lies under the grey that drains its swatch, where an icon stands over it.
		const drained = parent?.parent?.item?.attrs.checked === "0"
		const letter = parent?.has("ob-tile")
			? "#1c1c1e"
			: drained
				? over("#ffffff", "#666360", 0.82)
				: "#ffffff"
		set({ size: 11, weight: 700, family: "rounded", color: letter })
	}
	if (parent?.has("ob-tile") && n.tag === "img") {
		a.monogram = parent.attrs.get("data-initial") ?? "•"
		set({ width: 14, height: 14, color: "#1c1c1e", align: "center", justify: "center" })
	}
	if (parent?.has("ob-part-swatch") && n.tag === "img") {
		a.monogram = parent.attrs.get("data-initial") ?? "•"
		set({ width: 44, height: 44, color: ink, align: "center", justify: "center" })
	}
	if (kind === "ob-more") {
		type(11.5, 600, muted)
		set({ numeric: "tabular", "margin-left": 2 })
	}
	if (kind === "ob-tick") {
		const on = parent?.item?.attrs.checked === "1"
		const profile = parent?.has("ob-part-profile")
		box(21, profile ? 11 : 6)
		center()
		set({ fill: on ? ink : "#00000000", color: paper, checked: on ? 1 : 0 })
		if (!on) edge(alpha(ink, 0.3), 1.5)
		if (parent?.has("ob-part-usage"))
			set({
				width: 34,
				height: 20,
				radius: 10,
				fill: on ? "#bd502c" : alpha(ink, 0.3),
				usageSwitch: 1,
				absolute: 1,
				top: tight ? 11 : 17,
				left: content - 54,
			})
		if (profile) a.radio = "1"
	}
	if (kind === "ob-bone") {
		set({ height: tight ? 52 : 60, radius: 16, fill: veil, width: content, shimmer: veilStrong })
		a.opacity = String([1, 0.7, 0.4][parent?.children.indexOf(n) ?? 0] ?? 0.4)
	}
	if (kind === "ob-note") {
		type(12.5, 500, muted)
		set({ axis: "row", align: "flex-start", justify: "center", gap: 7, leading: 1.45, wrap: 1 })
		a.width = String(Math.min(420, content))
		if (!step) a["margin-top"] = "14"
		if (parent?.has("ob-privacy"))
			set({ width: content - 40, "margin-top": tight ? 10 : 14, leading: 1.5, size: 13 })
	}
	if (parent?.has("ob-note") && n.tag === "span" && !has("icon")) {
		// Words of ink among its words, and a link in them, wrap with them as one paragraph: each run
		// says whether it is strong, or which part pressing it presses (`.ob-note strong`, `.ob-link`).
		set({ grow: 1 })
		const runs = n.children.map((c) => [c.label(), c.has("ob-link") ? c.id : c.tag === "strong"])
		if (runs.some(([, kind]) => kind !== false))
			set({ words: JSON.stringify(runs), strong: `600 ${ink}` })
	}
	if (parent?.has("ob-note") && n.tag === "text") a.shrink = "1"
	if (kind === "ob-progress") set({ align: "center", gap: 0, width: content })
	if (kind === "ob-bar") {
		set({ width: Math.min(320, content), height: 6, radius: 3, fill: veilStrong, clip: 1 })
		a.label = n.attrs.get("aria-label") ?? ""
	}
	if (kind === "ob-bar-fill")
		set({ fraction: Number(n.attrs.get("data-fraction") ?? 0), fill: ink, radius: 3 })
	if (kind === "ob-problems") {
		type(12.5, 500, ink)
		set({ gap: 4, width: content, radius: 14, fill: card, leading: 1.45, wrap: 1, scroll: 1, shrink: 1 })
		set({ "padding-top": 12, "padding-right": 16, "padding-bottom": 12, "padding-left": 32 })
		edge(cardEdge)
	}
	if (parent?.has("ob-problems") && n.tag === "li") a.bullet = ink
	if (kind === "ob-window") {
		// The browser in small, in the theme: its colours are the window's own roles for that backdrop.
		if (state) Object.assign(a, themePaint({ backdrop: shownTheme(state).backdrop, page: null }))
		const height = Math.round(h * 0.8)
		set({
			absolute: 1,
			left: panel + Math.round((w - panel) * 0.15),
			top: Math.round((h - height) / 2),
			width: Math.round(height * 1.52),
			height,
			radius: 12,
		})
		if (panel === w) a.hidden = "1"
	}

	if (kind === "ob-theme-name") type(14, 600, muted)
	if (kind === "ob-swatches" || kind === "ob-swatch") {
		const swatchGap = tight ? 4 : 6
		const columns = 6
		const rows = 3
		// Each target includes the selection ring and its gutter.
		const width = Math.floor((content - (columns - 1) * swatchGap) / columns)
		const height = Math.min(tight ? 44 : 60, Math.round(width * 0.82))
		if (kind === "ob-swatches") {
			set({
				axis: "row",
				align: "center",
				justify: "center",
				gap: swatchGap,
				flexWrap: 1,
				width: content,
			})
			// Imported spaces and saved colours can extend the grid beyond its three preset rows.
			if (n.children.length > columns * rows)
				set({ scroll: 1, shrink: 1, maxHeight: rows * height + (rows - 1) * swatchGap })
		} else {
			const theme = state?.themes.find((t) => t.id === n.attrs.get("data-theme"))
			if (state && theme) Object.assign(a, backdropPaint(backdropOf(theme, state.appearance)))
			set({
				width,
				height,
				radius: tight ? 12 : 14,
				corners: "round",
				swatchEdge: dark ? "#ffffff2b" : "#1c1c1e20",
			})
			// `.ob-swatch:hover`.
			a.hoverScale = "1.03"
			if (pressed()) a.picked = action
		}
	}
	if (kind === "ob-footer") set({ align: "center", justify: "center", gap: 4, width: content })
	if (kind === "ob-aside") {
		type(12.5, 500, muted)
		set({ "margin-right": 6, shrink: 1 })
	}
	if (kind === "ob-button") {
		const primary = has("primary")
		set({
			axis: "row",
			align: "center",
			justify: "center",
			width: content,
			height: primary ? (tight ? 40 : BUTTON) : 32,
			radius: 10,
		})

		type(14, 600, primary ? paper : muted)
		// A tint over the button, as `.ob-button:hover` deepens its veil and the main one pales. Pressing
		// it adds none: it only makes it smaller (`.ob-button:active`).
		set({ fill: primary ? action : "#00000000", hover: primary ? alpha(paper, 0.12) : alpha(ink, 0.055) })
		a.label = n.children[0]?.label() ?? n.label()
		if (primary) {
			a.numeric = "tabular"
			// It says all it will bring, so in a narrow window it is the one that gives way.
			a.shrink = "1"
		}
		if (n.attrs.get("aria-disabled") === "true") set({ disabled: 1, opacity: 0.4 })
	}
	if (parent?.has("ob-button") && n.tag === "span") a.shrink = "1"
	if (parent?.has("ob-button") && n.tag === "kbd") {
		box(24, 6)
		set({ absolute: 1, left: content - 35, top: ((tight ? 40 : BUTTON) - 24) / 2 })
		center()
		set({ fill: alpha(paper, 0.18), size: 12, weight: 600, color: paper })
	}
	if (kind === "ob-dots") {
		const count = n.children.length - 1
		set({ axis: "row", align: "center", gap: 6, absolute: 1, top: h - (tight ? 20 : 34) })
		a.left = String(Math.round((panel - count * 12 - 6) / 2))
		a.index = n.attrs.get("data-index") ?? "0"
	}
	if (kind === "ob-dot") {
		box(6, 3)
		// The dots after this step's stand further along, to make the longer one room.
		set({ fill: alpha(ink, 0.22), slide: has("after") ? 12 : 0 })
	}
	if (kind === "ob-dot-here") {
		set({ absolute: 1, left: 0, top: 0, width: 18, height: 6, radius: 3, fill: action })
		a.slide = String(Number(parent?.item?.attrs.index ?? 0) * 12)
	}
	if (has("icon")) {
		const inside = parent?.item?.attrs
		a.color = inside?.color ?? ink
		if (parent?.has("ob-tick")) {
			a.width = a.height = "13"
			if (inside?.checked !== "1" || inside.usageSwitch || inside.radio) a.hidden = "1"
		}
		if (parent?.has("ob-note")) {
			a.width = a.height = "13"
			a["margin-top"] = "2"
		}
	}

	if (!kind && !has("icon") && parent?.item) {
		for (const prop of INHERITED) {
			const v = parent.item.attrs[prop]
			if (v) a[prop] = v
		}
	}
	if (n.tag === "text" && parent?.has("ob-title")) {
		// `text-wrap: balance`: a title on two lines has them as long as each other.
		a.balance = String(content)
	} else if (n.tag === "text" && a.wrap && !a.shrink) {
		// Text that wraps fills the part it is in, unless that part is as wide as its words.
		a.width = "100%"
		// `text-wrap: pretty`: the last word of what a step says is not left alone on a line.
		if (parent?.has("ob-detail") || parent?.has("ob-part-meta")) a.pretty = "wrap"
	}
	return true
}
