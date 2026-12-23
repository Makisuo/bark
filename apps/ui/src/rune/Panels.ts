import type { BrowserState } from "@bark/protocol"
import { littlePromptHang, popoverStyle } from "./Popovers.ts"
import { cardStyle } from "./Cards.ts"
import { folderPreviewStyle } from "./FolderPreview.ts"
import { splitDragStyle, type SplitPointer } from "./SplitDrag.ts"
import { welcomeStyle } from "./Welcome.ts"
import { importStyle } from "./Imports.ts"
import { peekLittleStyle } from "./PeekLittle.ts"
import { switcherStyle } from "./Switcher.ts"
import { linkPreviewStyle } from "./LinkPreview.ts"
import { littleMoveStyle } from "./LittleMove.ts"
import type { Node } from "./Host.ts"
import { INHERITED, nativeStyle, type ShellStyle } from "./Styles.ts"
import { always, cascade, type Part, rule, type Rule, where } from "./rules.ts"
import { numberRow, type SurfaceControlAction } from "./Wire.ts"
import { controlStyles, panelStyles, resolveStyle } from "./BarkDesign.ts"
import { tesseraLayer, tesseraStyle, tesseraText } from "./TesseraStyles.ts"

/** Declared Tessera panel themes: styled declaratively via `BarkDesign`, bypassing generic HTML `PARTS`. */
const TESSERA_THEMES: ReadonlySet<string> = new Set([
	"palette",
	"formSheet",
	"settings",
	"switcher",
	"findBar",
	"promptPopover",
	"profileEditor",
	"downloads",
	"peek",
])

type Size = { width: number; height: number }
export type { SurfaceControlAction }
export interface Surface {
	/** Disjoint node IDs when the shell and overlay share a single canvas. */
	rootId?: number
	size: () => Size
	control: (action: SurfaceControlAction, data: string) => void
	view?: () => string | undefined
}

const row: ShellStyle = { layout: "row", gap: 6 }
const button: ShellStyle = {
	...row,
	height: 30,
	radius: 7,
	inset: [0, 7, 0, 7],
	hover: "key",
	press: "line",
}
// These recipes are shared by every row. Compile once, including across resizes.
const buttonAttrs = nativeStyle(button, false)
const recipes = new Map<string, ReturnType<typeof nativeStyle>>()
function group(names: string, style: ShellStyle) {
	const attrs = nativeStyle(style, false)
	for (const name of names.split(" ")) recipes.set(name, attrs)
}
group("spacer", { expand: true })
group("new-menu-title", { expand: true })
// The plus menu, from the `.new-menu-*` rules: always dark, whatever the theme's scheme.
group("new-menu-row", { ...row, gap: 12, height: 38, inset: [0, 10, 0, 10], radius: 9, weight: 600 })
group("new-menu-shortcut", { ...row, gap: 3, weight: 500 })
group("mod-titlebar", row)

export function panelStyle(
	n: Node,
	a: Record<string, string>,
	size: Size,
	state: BrowserState | null,
	view?: string,
	pointer: SplitPointer = null,
) {
	if ((view === undefined || view === "overlay") && welcomeStyle(n, a, size.width, size.height, state))
		return
	if ((view === undefined || view === "overlay") && importStyle(n, a, size.width, size.height, state))
		return
	// What the main window's rules handed down is not the part's own. It is set aside, so that what a
	// recipe sets is its own whatever the value: the same ink as the one handed down is still a choice.
	const handed = new Map<string, string | undefined>()
	for (const k of n.style?.inherited ?? []) {
		handed.set(k, a[k])
		delete a[k]
	}
	partStyle(n, a, size, state, pointer)
	if (view === "little") {
		peekLittleStyle(n, a, size, state)
	} else if (view === "little-menu") {
		littleMoveStyle(n, a, size, state)
	} else if (view === "little-prompt") {
		// Without the main overlay wrapper the prompt must size its own backdrop.
		if (n.has("prompt-layer")) full(a)
		popoverStyle(n, a, size, state, littlePromptHang(size.width))
	} else if (view !== "mod") {
		if (!switcherStyle(n, a, size)) {
			popoverStyle(n, a, size, state)
			cardStyle(n, a, size, state)
			folderPreviewStyle(n, a, size, state)
			peekLittleStyle(n, a, size, state)
			linkPreviewStyle(n, a, size, state)
			if (view === undefined) littleMoveStyle(n, a, size, state)
		}
	}
	// CSS hands colour and font down the tree. A part keeps what a recipe of its own set and
	// takes the rest from its parent as drawn, so a row's recipe reaches the labels inside it.
	const from = n.parent?.item?.attrs
	for (const k of INHERITED) {
		if (a[k] !== undefined) continue
		const value = from?.[k] ?? handed.get(k)
		if (value !== undefined) a[k] = value
	}
}

function partStyle(n: Node, a: Attributes, size: Size, state: BrowserState | null, pointer: SplitPointer) {
	const { width: w, height: h } = size
	const classes = n.style?.classes ?? []
	const has = (name: string) => classes.includes(name)
	if (n.tag === "text") {
		if (n.parent?.tag === "p" || n.parent?.tag === "strong") a.wrap = "1"
		tesseraText(n, a)
		return
	}
	const fraction = n.attrs.get("data-fraction")
	if (fraction !== undefined) {
		style(a, { height: 5, radius: 3, background: "line" })
		a.progress = String(Number(fraction) * 100)
	}
	if (has("overlay") || has("little-arc") || has("mod-window")) {
		full(a)
		if (has("overlay")) delete a.fill
		return
	}
	if (n.parent?.has("overlay")) {
		a.layer = "1"
		at(a, 0, 0)
		full(a)
		if (tesseraLayer(n, a)) return
		if (!n.children.length || has("leaving")) a.hidden = "1"
		return
	}
	if (splitDragStyle(n, a, w, h, state, pointer)) return
	if (has("backdrop") || n.attrs.has("hidden")) {
		a.hidden = "1"
		return
	}
	const themeName = n.style?.themeName
	if (themeName !== undefined && TESSERA_THEMES.has(themeName)) {
		if (n.tag === "input" || n.tag === "textarea") {
			a.type = n.attrs.get("type") ?? "text"
			a.placeholder = n.attrs.get("placeholder") ?? ""
		}
		if (n.attrs.get("data-ts-part") === "backdrop" && n.parent?.attrs.get("data-ts") === "popover") {
			Object.assign(a, resolveStyle(controlStyles.popoverBackdrop, { theme: n.style?.theme }))
			return
		}
		tesseraStyle(n, a, size, state)
		return
	}
	cascade(PARTS, partOf(n, size, state, true), a)
	const plain = partOf(n, size, state, false)
	cascade(NEW_MENU, plain, a)
	tesseraStyle(n, a, size, state)
}

type Attributes = Record<string, string>
/** A part of a surface as its rules see it (`Part` in `rules.ts`), with the surface's size and the state. */
interface PanelPart extends Part {
	readonly n: Node
	readonly classes: ReadonlyArray<string>
	readonly w: number
	readonly h: number
	readonly state: BrowserState | null
}
/**
 * `n` as the rules see it. The surface's own rules read the classes the main window's styles gave it (`styled`),
 * the palette's and the plus menu's its class attribute; either reads its parent's class attribute.
 */
const partOf = (
	n: Node,
	{ width: w, height: h }: Size,
	state: BrowserState | null,
	styled: boolean,
): PanelPart => {
	const classes = styled ? (n.style?.classes ?? []) : (n.attrs.get("class")?.split(" ") ?? [])
	return {
		tag: n.tag,
		has: (name) => classes.includes(name),
		attr: (name) => n.attrs.get(name),
		inside: (name) => n.parent?.has(name) === true,
		parentTag: n.parent?.tag,
		n,
		classes,
		w,
		h,
		state,
	}
}
const part = rule<PanelPart, Attributes>
const every = always<PanelPart, Attributes>
const on = where<PanelPart, Attributes>
const both =
	(...tests: ReadonlyArray<(part: PanelPart) => boolean>) =>
	(part: PanelPart) =>
		tests.every((test) => test(part))
const style = (a: Attributes, s: ShellStyle) => Object.assign(a, nativeStyle(s, false))
const at = (a: Attributes, x: number, y: number) =>
	Object.assign(a, { absolute: "1", left: String(x), top: String(y) })
const full = (a: Attributes) => Object.assign(a, { width: "100%", height: "100%" })
// The window point a placed panel hangs from, in units of its own box: it opens about it.
const pivot = (a: Attributes, x: number, y: number) => {
	a.pivot = numberRow("pivot", [
		(x - Number(a.left)) / Number(a.width),
		(y - Number(a.top)) / Number(a.height),
	])
}

/** The surfaces' own rules, from the web's: buttons, key caps, rows picked, the palette's box and fields. */
const PARTS: ReadonlyArray<Rule<PanelPart, Attributes>> = [
	part("button:not(.icon-button):not(.mod-expand)", buttonAttrs),
	every(({ classes }, a) => {
		for (const name of classes) {
			const recipe = recipes.get(name)
			if (recipe) Object.assign(a, recipe)
		}
	}),
	part(".toast-text", { shrink: "1" }),
	part("hr", (_, a) => {
		delete a.grow
		style(a, { height: 1, margin: [3, 0, 3, 0] })
	}),
	// One key cap for every surface: the web's are 11px, 20 tall and at least 18 wide.
	part("kbd:not(.new-menu-shortcut)", (_, a) => {
		style(a, {
			layout: "row",
			justify: "center",
			height: 20,
			inset: [0, 4, 0, 4],
			radius: 5,
			background: "key",
			foreground: "muted",
			size: 11,
			weight: 500,
			numeric: "tabular",
		})
		a.minWidth = "18"
	}),
	part(".highlighted, .selected, [aria-pressed=true], [aria-selected=true]", { fill: "ink-line" }),
	// The web keeps a selected segment or row in the text colour and marks it with its fill.
	// Only a picked icon takes the accent, and a primary button inverts.
	part(".chosen", { color: "ink-accent" }),
	part("button.primary", (_, a) => style(a, { background: "text", foreground: "palette" })),
	part(".site-backdrop, .te-outside, .dl-outside, .bark-menu-backdrop", (_, a) => {
		at(a, 0, 0)
		full(a)
	}),
	// `.new-menu`: its right edge 22 past the plus's middle, kept 8 inside the window, and its
	// arrow's tip 4 above the plus. The web never moves it down, so neither does this.
	part(".new-menu", ({ n, w, h, state }, a) => {
		const overlay = state?.overlay
		const anchor = overlay && "anchor" in overlay ? overlay.anchor : null
		const middle = anchor ? anchor.x + anchor.width / 2 : 0
		const height = 12 + n.children.reduce((sum, c) => sum + (c.tag === "hr" ? 11 : 38), 0)
		const left = Math.max(8, Math.min(middle + 22 - NEW_MENU_WIDTH, w - NEW_MENU_WIDTH - 8))
		const top = (anchor?.y ?? h) - 12 - height
		style(a, { width: NEW_MENU_WIDTH, height, radius: 14, padding: 6, gap: 0, shadow: "new-menu" })
		Object.assign(a, resolveStyle(panelStyles.menuDarkPanel), {
			panel: "1",
			color: NEW_MENU_TEXT,
		})
		at(a, left, top)
		// A 12 point square on its corner, 5 below the card, over the plus.
		a.arrow = numberRow("arrow", [middle - left - 6, height - 7])
		pivot(a, middle, top + height + 8)
	}),
	part("input[role=combobox]", { navigate: "1" }),
	part("input[role=combobox]", ({ attr }, a) => {
		if (attr("data-scope")) a.scope = "1"
		const suffix = attr("data-completion")
		if (suffix) a.completion = suffix
	}),
	part(".selected > .icon", { color: "ink-accent" }),
	part("input, textarea", ({ n, tag, attr }, a) => {
		const type = attr("type") ?? "text"
		a.type = type
		a.placeholder = attr("placeholder") ?? ""
		if (type === "checkbox") {
			a.toggle = "1"
			style(a, {
				width: 18,
				height: 18,
				radius: 5,
				background: n.attrs.has("checked") ? "accent" : "field",
			})
			return
		}
		style(a, { height: tag === "textarea" ? 105 : 32, justify: "center", radius: 6, foreground: "text" })
		if (n.parent?.item?.attrs.axis === "row") a.grow = "1"
		if (type === "range") {
			a.range = attr("value") ?? "0"
			a.min = attr("min") ?? "0"
			a.step = attr("step") ?? "1"
			return
		}
		const plain = n.parent?.has("find-bar")
		if (plain || attr("autocomplete") === "username") a.autofocus = "1"
		if (tag === "textarea") style(a, { background: "key", padding: 8 })
		else if (!plain) style(a, { background: "key", inset: [8, 7, 8, 7] })
		else style(a, { inset: [8, 0, 8, 0] })
	}),
]

/** The plus menu's own colours (`.new-menu`): light text on a dark card in every theme. */
const NEW_MENU_WIDTH = 248
const NEW_MENU_TEXT = "#fbf3ee"

/** The plus menu's rows (`.new-menu-*`). The pointer and the arrow keys both move `highlighted`: no hover of its own. */
const NEW_MENU: ReadonlyArray<Rule<PanelPart, Attributes>> = [
	part(".new-menu-rule", (_, a) =>
		Object.assign(a, nativeStyle({ height: 1, margin: [5, 10, 5, 10] }, false), { fill: "#ffffff1f" }),
	),
	part(".new-menu-shortcut", { color: NEW_MENU_TEXT + "e6" }),
	part(".new-menu-row", (_, a) => {
		delete a.hover
		a.press = "new-menu-press"
	}),
	part(".new-menu-row[disabled]", (_, a) => {
		a.opacity = "0.4"
		delete a.press
	}),
	part(
		".new-menu-row.highlighted",
		{ fill: "new-menu-hover" },
		({ attr }) => attr("disabled") === undefined,
	),
	on(
		both(
			({ has }) => has("icon") || has("favicon"),
			(p) => p.inside("new-menu-row"),
		),
		{ width: "18", height: "18" },
	),
]
