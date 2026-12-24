import { type BrowserState, hexOfHsl } from "@bark/protocol"
import type { Node } from "./Host.ts"
import { siteTurn, themedSitePaint } from "../site-paint.ts"
import { averageColor, blendedColors, shownTheme } from "../theme.ts"
import { numberRow } from "./Wire.ts"

/**
 * The import sheets (`ArcImport.ts`, `ChromiumImport.ts`, `import-sheet.ts`) as Rune draws them: a recipe
 * for every `.arc-*` part, with its sizes, colours and shadows. Its
 * surface is the site surface in the theme's scheme and colour, as every other sheet Rune draws; the cards
 * keep the colours of the browsers they bring in, and the Import key its cedar.
 */

type Attrs = Record<string, string>
type Rgb = readonly [red: number, green: number, blue: number]

const CEDAR = "#c2542d"
const AMBER = "#f2a541"
/** `.arc-sheet`'s width and the room it keeps to the window's edges. */
const SHEET = 560
const SIDE = 16
/** `.arc-glow` and its lights, which reach `inset: -80px -48px 0` past it. */
const GLOW = { height: 240, above: 80, beside: 48, blur: 28, end: 0.72, saturation: 1.15 }
/** The four lights: where each sits in the glow's box and how far it reaches, as shares of that box. */
const LIGHTS: ReadonlyArray<readonly [x: number, y: number, rx: number, ry: number]> = [
	[0.1, 0.06, 0.42, 0.78],
	[0.42, -0.08, 0.4, 0.7],
	[0.72, 0.02, 0.4, 0.76],
	[1, 0.14, 0.36, 0.68],
]

/** The two colours the components name in words: the paper a card's colours are deepened with. */
const hexNamed = (color: string) => (color === "white" ? "#ffffff" : color === "black" ? "#000000" : color)
const HSL = /^hsl\(([\d.]+) ([\d.]+)% ([\d.]+)%\)$/
const HEX = /^#[0-9a-f]{6}$/i
/** A colour the components name (`#rrggbb`, `hsl(h s% l%)`, white or black) as its three channels. */
const rgbOf = (color: string): Rgb => {
	const hsl = HSL.exec(color)
	const named = hexNamed(color)
	const hex = hsl
		? hexOfHsl({ h: Number(hsl[1]), s: Number(hsl[2]) / 100, l: Number(hsl[3]) / 100 })
		: HEX.test(named)
			? named
			: "#000000"
	const channel = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16)
	return [channel(1), channel(3), channel(5)]
}
const byte = (value: number) =>
	Math.round(Math.max(0, Math.min(255, value)))
		.toString(16)
		.padStart(2, "0")
const hexOf = (rgb: Rgb, alpha = 1) => "#" + rgb.map(byte).join("") + (alpha < 1 ? byte(alpha * 255) : "")
/** `color-mix(in srgb, a share, b)`. */
const mix = (a: Rgb, b: Rgb, share: number): Rgb => [
	b[0] + (a[0] - b[0]) * share,
	b[1] + (a[1] - b[1]) * share,
	b[2] + (a[2] - b[2]) * share,
]
const lumaOf = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b
/** CSS `saturate(amount)`; under 1 it is `grayscale(1 - amount)`. */
const saturate = (rgb: Rgb, amount: number): Rgb => {
	const luma = lumaOf(rgb)
	return [luma + (rgb[0] - luma) * amount, luma + (rgb[1] - luma) * amount, luma + (rgb[2] - luma) * amount]
}

/** `--arc-*` on `.arc-layer` and the root tokens the sheet uses, in the theme's scheme and colour. */
const paints = (state: BrowserState | null) => {
	const { backdrop } = shownTheme(state)
	const dark = backdrop.scheme === "Dark"
	const solid = averageColor(blendedColors(backdrop))
	// Bark's warm browns, turned to the theme's hue as the site surface is.
	const turn = siteTurn(!dark, solid)
	const site = themedSitePaint(!dark, solid)
	const text = rgbOf(turn(dark ? "#f8ece2" : "#2c1a11"))
	return {
		dark,
		turn,
		text,
		sheet: site.sheet,
		sheetEnd: site["sheet-end"],
		well: site.well,
		quiet: site.tile,
		quietHover: site["tile-hover"],
		// `--site-rim` inside the edge and `--site-edge` outside it, over `--site-shadow`'s three drops.
		sheetShadow: [
			`0 0 0 0.5 ${site.rim} inset`,
			`0 0 0 0.5 ${site.edge}`,
			`0 1 2 0 ${site["drop-near"]}`,
			`0 8 22 0 ${site["drop-mid"]}`,
			`0 28 64 0 ${site["drop-far"]}`,
		].join(";"),
		ink: hexOf(text),
		muted: hexOf(text, 0.68),
		scrim: turn(dark ? "#0803018a" : "#3a1e1047"),
		card: turn(dark ? "#ffece014" : "#ffffff"),
		cardEdge: turn(dark ? "#ffece01a" : "#421e0c1a"),
		cardShadow: dark ? "#00000033" : turn("#421e0c12"),
		tile: turn(dark ? "#f6ebe2" : "#ffffff"),
		tileEdge: dark ? "#00000066" : turn("#421e0c21"),
		ring: turn(dark ? "#f8ece247" : "#2c1a113d"),
		glow: dark ? 0.46 : 0.55,
		focus: turn(dark ? "#ffc071" : "#903719"),
	}
}
// The sheet's paint for the state it was last drawn in: every part of it asks.
let painted: { readonly state: BrowserState | null; readonly paint: ReturnType<typeof paints> } | undefined
const paintOf = (state: BrowserState | null) => {
	if (painted === undefined || painted.state !== state) painted = { state, paint: paints(state) }
	return painted.paint
}

/** The first part up from `n` (itself included) that has one of `names`. */
const closest = (n: Node, ...names: string[]) => {
	for (let at: Node | undefined = n; at; at = at.parent) if (names.some((name) => at.has(name))) return at
	return undefined
}
/** What a card or the sheet is painted in: `tinted` in `presentation.ts` leaves it here. */
const tintOf = (n: Node | undefined) => n?.attrs.get("bark-tint")?.split(",") ?? []
/** A card or a chip left unticked: it lies flat and loses its colour. */
const isOff = (n: Node | undefined) => n?.attrs.get("aria-pressed") === "false" || Boolean(n?.has("off"))

/** A paragraph's words in order, and whether each run is in a `strong`. */
const wordsOf = (n: Node, strong = false): Array<[string, boolean]> =>
	n.children.flatMap((child): Array<[string, boolean]> =>
		child.tag === "text"
			? [[child.text ?? "", strong]]
			: wordsOf(child, strong || child.tag === "strong"),
	)

/** What text and glyphs take from the part they are in. */
const INHERITED = [
	"color",
	"size",
	"weight",
	"tracking",
	"leading",
	"numeric",
	"family",
	"wrap",
	"anywhere",
	"selectable",
	"balance",
] as const

/** A part of a sheet, whose look depends on the card and the sheet around it. */
export const isImportPart = (n: Node) =>
	Boolean(n.item?.attrs.arc) || Boolean(n.style?.classes.some((name) => name.startsWith("arc-")))

export function importStyle(n: Node, a: Attrs, w: number, h: number, state: BrowserState | null) {
	const parent = n.parent
	const has = (name: string) => Boolean(n.has(name))
	const inside = (name: string) => Boolean(parent?.has(name))
	const arc = n.style?.classes.some((name) => name.startsWith("arc-")) ?? false
	if (!arc && !parent?.item?.attrs.arc) return false
	const p = paintOf(state)
	const dark = p.dark
	a.arc = dark ? "dark" : "light"
	const own = new Set<string>()
	const set = (attrs: Readonly<Record<string, string | number>>) => {
		for (const [name, value] of Object.entries(attrs)) {
			a[name] = String(value)
			own.add(name)
		}
	}
	const pad = (top: number, right: number, bottom: number, left: number) =>
		set({ "padding-top": top, "padding-right": right, "padding-bottom": bottom, "padding-left": left })
	const margin = (top: number, right: number, bottom: number, left: number) =>
		set({ "margin-top": top, "margin-right": right, "margin-bottom": bottom, "margin-left": left })
	const type = (size: number, weight: number, line: number) => set({ size, weight, leading: line / size })
	const box = (size: number, radius: number) =>
		set({ width: size, height: size, radius, align: "center", justify: "center" })
	const row = (gap: number) => set({ axis: "row", align: "center", gap })
	const column = (gap = 0) => set({ axis: "column", gap })
	/** `.arc-sheet :focus-visible`. */
	const ring = () => set({ focusRing: numberRow("focusRing", [2, 2], p.focus) })
	// The recipes of the main window dim a disabled control and tint a hovered one. Here every
	// state is the sheet's own.
	for (const key of ["opacity", "hover", "press", "fill", "fillEnd"]) delete a[key]

	const sheetWidth = Math.max(1, Math.min(SHEET, w - 2 * SIDE))
	const narrow = w <= 500
	const short = h <= 660
	// In a narrow window a space's tabs give their room to its name.
	const hides = (tiles: Node) => narrow && Boolean(tiles.parent?.has("arc-space"))
	const sheet = closest(n, "arc-sheet")
	const card = closest(n, "arc-card")
	const chip = closest(n, "arc-chip")
	// A chip answers for itself. Everything else in a card follows the card.
	const off = chip ? isOff(chip) : isOff(card)
	const [from = CEDAR, to = AMBER, ink = "#ffffff", paper = "black"] = tintOf(card)
	const tone = (rgb: Rgb): Rgb => (off ? saturate(rgb, 0.15) : rgb)
	/** `--arc-fill`: the card's colours, deepened so the monogram and the tick read on them. */
	const fill = () => {
		const deep = (color: string) => hexOf(tone(mix(rgbOf(color), rgbOf(paper), 0.44)))
		return `145 ${deep(from)} 0 ${deep(to)} 1`
	}

	if (has("arc-layer")) {
		// The sheet stands in the middle of its layer, as tall as what it shows.
		set({ layer: 1, absolute: 1, left: 0, top: 0, width: "100%", height: "100%" })
		set({ axis: "column", align: "center", justify: "center" })
		if (!n.children.length || has("leaving")) a.hidden = "1"
	}
	if (has("arc-scrim")) set({ absolute: 1, left: 0, top: 0, width: "100%", height: "100%", fill: p.scrim })
	if (has("arc-sheet")) {
		column()
		set({ width: sheetWidth, maxHeight: Math.max(1, Math.min(720, h - 48)), radius: 24 })
		set({ fill: p.sheet, fillEnd: p.sheetEnd, shadows: p.sheetShadow, clip: 1, panel: 1 })
		// `.arc-sheet:focus`: it takes the keyboard so that Tab starts from it, and shows no ring for that.
		set({ focusRing: numberRow("focusRing", [0, 0], "#00000000"), color: p.ink })
	}
	if (has("arc-glow")) {
		const width = sheetWidth + 2 * GLOW.beside
		const height = GLOW.height + GLOW.above
		const colors = tintOf(sheet)
		set({ absolute: 1, left: 0, top: 0, width: "100%", height: GLOW.height, inert: 1 })
		set({ opacity: p.glow * (sheet?.has("arc-done") ? 1.5 : 1), fadeEdges: `0 0 0 ${GLOW.height}` })
		set({
			lights: LIGHTS.map(([x, y, rx, ry], index) =>
				[
					hexOf(saturate(rgbOf(colors[index] ?? CEDAR), GLOW.saturation)),
					x,
					y,
					rx * width,
					ry * height,
				].join(" "),
			).join(";"),
			lightsOutset: `${GLOW.above} ${GLOW.beside} 0 ${GLOW.beside}`,
			lightsBlur: GLOW.blur,
			lightsEnd: GLOW.end,
		})
	}
	const side = narrow ? 22 : 28
	/** What the header leaves a line of its text (`text-wrap: balance`). */
	const room = Math.max(1, sheetWidth - 2 * side)
	if (has("arc-header")) {
		set({ axis: "column", align: "flex-start" })
		pad(short ? 20 : side, side, narrow ? 8 : 10, side)
	}
	if (has("arc-emblem")) {
		box(short ? 36 : 48, short ? 11 : 15)
		set({ "margin-bottom": short ? 12 : 20 })
		if (has("done")) {
			// `linear-gradient(150deg, amber -30%, cedar 75%)`, from where the tile's own box starts.
			const start = hexOf(mix(rgbOf(CEDAR), rgbOf(AMBER), 0.3 / 1.05))
			set({ linear: `150 ${start} 0 ${CEDAR} 0.75`, color: "#ffffff", pop: 1 })
			set({
				shadows: `0 1 0 0 #ffffff4d inset;0 0 0 0.5 #00000024 inset;0 1 1 0 ${p.turn("#421e0c1a")};0 8 20 0 #c2542d57`,
			})
		} else {
			// The app icon in small: the mark in ink on a white tile.
			set({ fill: p.tile, color: "#1c1c1e" })
			set({
				shadows: `0 0 0 0.5 ${p.tileEdge};0 1 1 0 ${p.turn("#421e0c14")};0 8 20 0 ${p.turn("#421e0c29")}`,
			})
		}
	}
	if (has("arc-title")) {
		const size = short ? 22 : 26
		set({ size, weight: 700, leading: 1.12, tracking: -0.02 * size, family: "rounded" })
		set({ wrap: 1, balance: room })
	}
	if (has("arc-detail")) {
		type(14, 450, 14 * 1.45)
		set({ "margin-top": 8, color: p.muted, wrap: 1, balance: room })
	}
	if (has("arc-summary")) {
		// What came over is counted in the text's own colour, in one paragraph with the rest.
		const words = wordsOf(n)
		if (words.some(([, strong]) => strong)) set({ words: JSON.stringify(words), strong: `700 ${p.ink}` })
	}
	if (has("arc-skipped")) {
		type(12.5, 500, 12.5 * 1.45)
		set({ "margin-top": 6, color: p.muted, wrap: 1, width: "100%" })
	}
	if (has("arc-reason")) {
		// Why Arc's sidebar could not be read, in the system's words: quiet, and selectable to pass on.
		type(12, 500, 12 * 1.45)
		pad(10, 12, 10, 12)
		set({ "margin-top": 16, maxHeight: 112, radius: 10, fill: p.quiet, color: p.muted, scroll: 1 })
		set({ family: "mono", wrap: 1, anywhere: 1, selectable: 1, width: "100%" })
	}
	if (has("arc-list")) {
		column(8)
		pad(10, 20, 18, 20)
		// It gives way before the heading and the buttons do, and fades under both.
		// However little room it has, it keeps its own padding.
		set({ shrink: 1, minHeight: 10 + 18, scrollFade: "10 18" })
		if (has("arc-skeleton")) set({ clip: 1 })
		else set({ scroll: 1 })
	}
	if (has("arc-label")) {
		type(12, 650, 16)
		margin(10, 4, 0, 4)
		set({ color: p.muted })
	}
	if (has("arc-card")) {
		const box = has("arc-extensions")
		const wraps = has("arc-favorites") || has("arc-signins")
		set({ radius: 16 })
		if (box) column()
		else {
			// Rune has one gap for both ways, so a card with a second line spaces its parts itself.
			row(wraps ? 0 : 12)
			pad(10, 14, wraps ? 12 : 10, 10)
			if (wraps) set({ flexWrap: 1 })
		}
		if (isOff(n)) {
			set({ shadows: `0 0 0 0.5 ${p.cardEdge}` })
			if (n.tag === "button" && !n.attrs.has("disabled")) set({ hover: p.quiet })
		} else {
			// Ticked, it is a solid card washed with its own colour.
			const wash = (color: string, alpha: number) => hexOf(rgbOf(color), alpha)
			set({ fill: p.card, shadows: `0 0 0 0.5 ${p.cardEdge};0 1 2 0 ${p.cardShadow}` })
			set({ linear: `100 ${wash(from, 0.17)} 0 ${wash(to, 0.08)} 0.5 ${wash(to, 0)} 0.82` })
		}
		if (n.tag === "button") {
			ring()
			if (!n.attrs.has("disabled")) set({ pressScale: 0.985 })
			const words = n.children.find((child) => child.has("arc-card-text"))
			a.label = words?.children.map((child) => child.label()).join(", ") ?? n.label()
		}
	}
	if (has("arc-card-head")) {
		row(12)
		pad(10, 14, 10, 10)
		set({ width: "100%", radius: 16 })
		ring()
		const words = n.children.find((child) => child.has("arc-card-text"))
		a.label = words?.children.map((child) => child.label()).join(", ") ?? n.label()
	}
	if (has("arc-swatch")) {
		box(40, 13)
		if (has("own-icon")) {
			// A browser's own icon brings its shape, colours and shadow. macOS leaves a tenth of its side clear
			// all round, which hangs outside the swatch's place, so the shape is as large as the other swatches.
			box(48, 0)
			margin(-4, -4, -4, -4)
		} else {
			set({ linear: fill(), color: hexOf(tone(rgbOf(ink))) })
			set({
				shadows: `0 1 0 0 #ffffff52 inset;0 0 0 0.5 #0000001f inset;0 1 2 0 ${p.turn("#421e0c29")}`,
			})
		}
		if (has("monogram")) set({ size: 17, weight: 700, leading: 1, family: "rounded" })
		else set({ size: 20, weight: 500, leading: 1 })
		if (off) set({ opacity: 0.9 })
		if (inside("arc-favorites") || inside("arc-signins")) set({ "margin-right": 12 })
	}
	if (has("arc-card-text")) {
		column(1)
		const wraps = card?.has("arc-favorites") || card?.has("arc-signins")
		// On a card with a second line the words are as wide as what the swatch and the tick leave.
		if (wraps && !inside("arc-card-head")) set({ width: Math.max(1, sheetWidth - 40 - 110) })
		else set({ grow: 1 })
		set({ color: hexOf(tone(p.text)) })
		if (off) set({ opacity: 0.9 })
	}
	if (has("arc-card-title")) {
		type(14, 620, 18)
		set({ tracking: -0.14 })
	}
	if (has("arc-card-meta")) {
		// Its count and its folders are two runs of one line.
		type(12, 500, 16)
		set({ axis: "row", color: hexOf(tone(p.text), 0.68), numeric: "tabular" })
	}
	if (has("arc-tiles")) {
		const favorites = inside("arc-favorites")
		row(favorites ? 6 : 4)
		if (favorites) {
			// A row of their own, clipped where the window is too narrow for them, with room for their shadows.
			margin(10, -2, -2, -2)
			pad(2, 2, 2, 2)
			set({ width: Math.max(1, sheetWidth - 40 - 24 + 4), clip: 1, radius: 0 })
		}
		if (off) set({ opacity: 0.9 })
		if (hides(n)) a.hidden = "1"
	}
	const big = closest(n, "arc-favorites") !== undefined
	if (has("arc-tile")) {
		box(big ? 32 : 26, big ? 10 : 8)
		// Favicons are drawn for a light page, so their tiles stay light in the dark.
		set({ fill: p.tile, shadows: `0 0 0 0.5 ${p.tileEdge};0 1 1.5 0 ${p.turn("#421e0c1a")}` })
		if (chip && off) set({ opacity: 0.9 })
	}
	if (has("arc-tile-letter")) {
		set({
			size: big ? 14 : 12,
			weight: 700,
			leading: 1,
			family: "rounded",
			color: hexOf(tone([146, 59, 29])),
		})
	}
	if (n.tag === "img" && inside("arc-tile")) {
		const size = big ? 18 : 16
		set({ width: size, height: size, radius: 3, monogram: parent?.attrs.get("data-initial") ?? "·" })
		set({ color: "#923b1d" })
	}
	if (n.tag === "img" && parent?.has("arc-swatch")) {
		set({ width: 48, height: 48, monogram: parent.attrs.get("data-initial") ?? "·" })
		set({ align: "center", justify: "center", color: p.ink })
	}
	if (has("arc-more")) {
		const size = big ? 32 : 26
		set({ axis: "row", align: "center", justify: "center", height: size, minWidth: size })
		set({ radius: size === 32 ? 10 : 8, fill: p.quiet, color: p.muted, numeric: "tabular" })
		set({ size: 11, weight: 650, "padding-left": 6, "padding-right": 6 })
	}
	if (has("arc-tick")) {
		box(22, 11)
		const head = closest(n, "arc-card-head")
		if (inside("arc-favorites") || inside("arc-signins")) set({ "margin-left": 12 })
		// The card's grid keeps a fourth column for the tick, after one for tiles. A card with no
		// tiles has its tick in the third, and the gap before the empty fourth is still there.
		else if (
			inside("arc-card") &&
			!parent?.children.some((child) => child.has("arc-tiles") && !hides(child))
		)
			set({ "margin-right": 12 })
		// A space with nothing pinned has no tick to give, and keeps its place for one.
		if (card?.attrs.has("disabled") || head?.attrs.has("disabled")) set({ opacity: 0 })
		else if (off) set({ ring: p.ring, ringWidth: 1.5 })
		else set({ linear: fill(), shadows: "0 0 0 0.5 #00000024 inset", color: ink })
	}
	if (has("arc-privacy")) {
		// The sign-ins' promise, under the card's head as the Favorites' tiles are under theirs.
		row(6)
		type(12, 500, 16)
		margin(10, 0, 0, 2)
		// A line of its own: all the card's padding leaves, less its own margin.
		set({ width: Math.max(1, sheetWidth - 40 - 24 - 2), color: p.muted })
	}
	if (has("arc-chips")) {
		row(6)
		pad(2, 10, 12, 10)
		set({ flexWrap: 1, align: "flex-start" })
	}
	if (has("arc-chip")) {
		row(7)
		set({ height: 34, radius: 11, "padding-left": 4, "padding-right": 9, size: 12.5, weight: 600 })
		set({ maxWidth: Math.max(1, sheetWidth - 40 - 20) })
		ring()
		if (has("installed")) set({ color: p.muted })
		else if (off) set({ ring: p.ring, hover: p.quiet, pressScale: 0.97 })
		else set({ fill: p.quiet, hoverFill: p.quietHover, pressScale: 0.97 })
		a.label = n.attrs.get("aria-label") ?? n.label()
	}
	if (has("arc-chip-name")) {
		set({ maxWidth: 168, shrink: 1 })
		if (off) set({ opacity: 0.9 })
	}
	if (has("arc-chip-mark")) {
		box(14, 0)
		// A quarter of the card's colour in the text's own, and the text's grey once it is in Bark.
		set({ color: chip?.has("installed") ? p.muted : hexOf(mix(rgbOf(from), p.text, 0.25)) })
	}
	if (has("arc-progress")) {
		column()
		pad(14, 28, 8, 28)
	}
	if (has("arc-bar")) {
		set({ height: 6, radius: 3, fill: p.well, clip: 1 })
		a.label = n.attrs.get("aria-label") ?? ""
	}
	if (has("arc-bar-fill")) {
		// The bar fills by sliding in from the left, so what shows is always its amber end.
		const fraction = Math.max(0, Math.min(1, Number(n.attrs.get("data-fraction") ?? 0)))
		const width = Math.max(1, sheetWidth - 56)
		set({ width: "100%", height: 6, radius: 3, clip: 1, linear: `90 ${CEDAR} 0 ${AMBER} 1` })
		set({ shift: `${(fraction - 1) * width} 0`, shiftMs: 600, shimmer: "#ffffff73 0.6 0.8 1 1.6" })
	}
	if (has("arc-step")) {
		set({ axis: "row", align: "center", justify: "between", gap: 12, "margin-top": 12 })
		type(13.5, 550, 13.5 * 1.3)
	}
	if (inside("arc-step") && n.tag === "span" && !has("arc-step-count")) set({ shrink: 1 })
	if (has("arc-step-count")) {
		type(12, 500, 12 * 1.3)
		set({ color: p.muted, numeric: "tabular" })
	}
	if (has("arc-keychain")) {
		set({ axis: "row", align: "flex-start", gap: 10, radius: 14, fill: p.quiet, color: p.muted })
		type(12.5, 450, 12.5 * 1.45)
		margin(16, -8, 0, -8)
		pad(12, 14, 12, 14)
	}
	if (inside("arc-keychain") && n.tag === "span" && !has("icon")) {
		// Its words, with the Keychain item's name in the text's own colour, wrap as one paragraph.
		// `.arc-keychain strong { white-space: nowrap }`: the name is never broken across two lines.
		const words = wordsOf(n).map(([text, strong]) => [
			strong ? text.replaceAll(" ", "\u00a0") : text,
			strong,
		])
		// `text-wrap: pretty`: the last word of the note is not left alone on a line.
		set({ grow: 1, words: JSON.stringify(words), strong: `600 ${p.ink}`, pretty: "wrap" })
	}
	if (has("arc-problems")) {
		// What did not come over, a sentence each: quiet, under the summary, and selectable to pass on.
		column()
		type(12.5, 450, 12.5 * 1.45)
		pad(10, 12, 10, 12)
		set({ "margin-top": 16, maxHeight: 132, radius: 12, fill: p.quiet, color: p.muted, scroll: 1 })
		set({ width: "100%", wrap: 1, selectable: 1 })
	}
	if (inside("arc-problems") && n.tag === "h2") {
		type(12, 650, 12 * 1.45)
		set({ "margin-bottom": 4, color: p.ink })
	}
	if (parent?.parent?.has("arc-problems") && n.tag === "li") {
		set({ "padding-left": 12, dot: `${hexOf(p.text, 0.68 * 0.6)} 4 2 ${0.62 * 12.5}` })
		if (parent.children.indexOf(n) > 0) set({ "margin-top": 2 })
	}
	if (has("arc-bone")) {
		// While Bark reads Arc, the list's place is held by its outline.
		set({ height: has("tall") ? 106 : 60, radius: 16, fill: p.quiet, clip: 1 })
		set({ shimmer: `${dark ? "#ffffff0f" : "#ffffff61"} 0.3 0.5 0.7 1.1` })
		set({ opacity: [1, 0.7, 0.4][parent?.children.indexOf(n) ?? 0] ?? 0.4 })
	}
	if (has("arc-footer")) {
		row(8)
		pad(12, 20, 20, 20)
	}
	if (has("arc-note")) {
		type(12, 500, 12 * 1.3)
		set({ grow: 1, "padding-left": 8, color: p.muted })
	}
	if (has("arc-button")) {
		const primary = has("primary")
		set({ axis: "row", align: "center", justify: "center", gap: 8, height: 36, radius: 11 })
		set({ size: 13.5, weight: 600, "padding-left": primary ? 16 : 14, "padding-right": primary ? 7 : 14 })
		ring()
		if (primary) {
			// Import: cedar, lit along its top edge, with the key that presses it.
			const waits = n.attrs.get("aria-disabled") === "true"
			const cedar = (hex: string) => (waits ? hexOf(saturate(rgbOf(hex), 0.4)) : hex)
			set({ fill: cedar("#b74e28"), fillEnd: cedar("#a23f1d"), color: "#ffffff", numeric: "tabular" })
			// It says all it will bring, so in a narrow window it is the one that gives way.
			set({ shrink: 1 })
			if (waits) set({ opacity: 0.5 })
			else {
				set({ hoverFill: "#bc5029", hoverFillEnd: "#ab4520", pressScale: 0.97 })
				set({
					shadows:
						"0 1 0 0 #ffffff3d inset;0 0 0 0.5 #00000029 inset;0 1 2 0 #782c104d;0 4 12 0 #c2542d42",
				})
			}
			a.label = n.children[0]?.label() ?? n.label()
		} else set({ fill: p.quiet, hoverFill: p.quietHover, pressScale: 0.97, color: p.ink })
	}
	if (inside("arc-button") && n.tag === "span") set({ shrink: 1 })
	if (inside("arc-button") && n.tag === "kbd") {
		box(22, 7)
		set({ fill: "#00000029", size: 12 })
	}
	if (has("icon") || has("mark")) {
		const within = parent?.item?.attrs
		a.color = within?.color ?? p.ink
		const size = inside("arc-emblem")
			? has("mark")
				? short
					? 21
					: 28
				: short
					? 18
					: 24
			: inside("arc-swatch")
				? 18
				: inside("arc-tick") || inside("arc-keychain")
					? 14
					: 12
		set({ width: size, height: size })
		if (inside("arc-keychain")) set({ "margin-top": 2 })
		// Unticked, the tick is an empty ring; a chip keeps its mark's place.
		if (off && (inside("arc-tick") || inside("arc-chip-mark"))) a.hidden = "1"
		// It moves only while Bark is at work: reading Arc, or bringing it over.
		if (has("mark") && (sheet?.has("arc-scanning") || sheet?.has("arc-importing")))
			set({ breathe: "0.35 1.8" })
	}
	if (parent?.item?.attrs.words !== undefined) a.hidden = "1"

	const around = parent?.item?.attrs
	if (around?.arc)
		for (const key of INHERITED) {
			const value = around[key]
			if (!own.has(key) && value !== undefined) a[key] = value
		}
	// The sign-ins' promise wraps beside its lock when the card is too narrow for one line.
	if (n.tag === "text" && inside("arc-privacy")) Object.assign(a, { wrap: "1", grow: "1" })
	// The footer's note takes a second line in the room its buttons leave.
	else if (n.tag === "text" && inside("arc-note")) Object.assign(a, { wrap: "1", width: "100%" })
	// Text that wraps fills the part it is in, unless it is balanced, which is as wide as its lines.
	else if (n.tag === "text" && a.wrap && !a.balance) a.width = "100%"
	return true
}
