/**
 * The folder preview (`FolderPreview.ts`), after Arc's: a dark card in every theme, 240 wide and 4 right of
 * the sidebar, centred on the folder's header (`folder-preview.ts` has its measures). Its search field is
 * 48 tall over a hairline, its rows 45 apart from 4 under it, and the first row is lit until the pointer
 * or the arrows move the light.
 */
import type { BrowserState } from "@bark/protocol"
import { PREVIEW, previewBox } from "../folder-preview.ts"
import type { Node } from "./Host.ts"
import { nativeStyle, type ShellStyle } from "./Styles.ts"

type Size = { width: number; height: number }
type Attrs = Record<string, string>

/** Its own colours, the same in both schemes: light words on a dark card. */
const INK = {
	surface: "#1d1c1f",
	text: "#f4f2f5",
	muted: "#f4f2f58c",
	rule: "#ffffff1a",
	lit: "#ffffff17",
	pressed: "#ffffff24",
	ring: "#ffffff14",
} as const

// A control arrives with the overlay documents' generic button or field recipe, which its own replaces.
const BOX = [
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
	"shadow",
	"grow",
	...["padding", "margin"].flatMap((edge) =>
		["top", "right", "bottom", "left"].map((side) => edge + "-" + side),
	),
]

const part = (style: ShellStyle, extra: Attrs = {}): Attrs => ({ ...nativeStyle(style, false), ...extra })
// Rune sets a field's one line at the top of its box, 1.3 of its size tall: this padding centres it.
const FIELD_SIZE = 14
const FIELD_PAD = (PREVIEW.search - FIELD_SIZE * 1.3) / 2

const recipes = new Map<string, Attrs>(
	Object.entries({
		"fp-search": part(
			{ layout: "row", gap: 9, height: PREVIEW.search, inset: [0, 14, 0, 14] },
			{ ruleBottom: INK.rule, color: INK.muted },
		),
		"fp-rows": part({ inset: [4, 6, 0, 6], gap: 0 }, { scroll: "1", shrink: "1", scrollMargin: "4" }),
		"fp-row": part(
			{ layout: "row", gap: 10, height: PREVIEW.row, inset: [0, 10, 0, 10], radius: 9, size: 13 },
			{ press: INK.pressed, color: INK.text, weight: "520" },
		),
		"fp-title": part({ expand: true }, { shrink: "1", clip: "1" }),
		"fp-empty": part(
			{ layout: "row", justify: "center", height: PREVIEW.row, inset: [4, 12, 0, 12], size: 13 },
			{ color: INK.muted },
		),
	}),
)

const within = (n: Node, name: string) => {
	for (let up = n.parent, depth = 0; up && depth < 4; up = up.parent, depth++) if (up.has(name)) return up
	return undefined
}

export function folderPreviewStyle(n: Node, a: Attrs, { height: h }: Size, state: BrowserState | null) {
	if (n.tag === "text") return
	const has = (name: string) => n.has(name)
	const overlay = state?.overlay?._tag === "FolderPreview" ? state.overlay : undefined
	for (const name of n.style?.classes ?? []) {
		const recipe = recipes.get(name)
		if (recipe === undefined) continue
		if (n.tag === "button") for (const key of BOX) delete a[key]
		Object.assign(a, recipe)
	}
	if (has("fp-outside"))
		Object.assign(a, { absolute: "1", left: "0", top: "0", width: "100%", height: "100%" })
	if (has("fp-anchor")) {
		// Over the folder's own header, which shows through it and takes its presses (`holeOf`): it hears the pointer.
		for (const key of BOX) delete a[key]
		const anchor = overlay?.anchor
		if (anchor !== undefined)
			Object.assign(a, {
				absolute: "1",
				left: String(anchor.x),
				top: String(anchor.y),
				width: String(anchor.width),
				height: String(anchor.height),
			})
	}
	if (has("folder-preview") && overlay !== undefined && state !== null) {
		const rows = Number(n.attrs.get("data-rows") ?? 0)
		const box = previewBox(overlay.anchor, state.sidebarWidth, rows, h)
		Object.assign(a, nativeStyle({ width: box.width, height: box.height, radius: 12, gap: 0 }, false), {
			absolute: "1",
			left: String(box.left),
			top: String(box.top),
			panel: "1",
			clip: "1",
			fill: INK.surface,
			ring: INK.ring,
			ringWidth: "1",
			shadow: "new-menu",
			color: INK.text,
			// It grows out of the header's side, at the header's height.
			pivot: `0 ${(overlay.anchor.y + overlay.anchor.height / 2 - box.top) / box.height}`,
		})
	}
	if (n.tag === "input" && n.parent?.has("fp-search")) {
		for (const key of [...BOX, "padding-right", "padding-left"]) delete a[key]
		Object.assign(a, nativeStyle({ expand: true, height: PREVIEW.search, size: FIELD_SIZE }, false), {
			"padding-top": String(FIELD_PAD),
			"padding-bottom": String(FIELD_PAD),
			// No autofocus: the card takes the keyboard once the pointer comes onto it (`FolderPreview.ts`).
			color: INK.text,
			caret: INK.text,
			placeholderInk: INK.muted,
			selection: "#ffffff40",
			selectionInk: INK.text,
		})
	}
	if (has("icon") && n.parent?.has("fp-search"))
		Object.assign(a, { width: "15", height: "15", color: INK.muted })
	if (has("fp-row") && has("highlighted")) a.fill = INK.lit
	if ((has("favicon") || has("icon")) && within(n, "fp-row")) {
		Object.assign(a, { width: "16", height: "16", radius: "4" })
		if (has("placeholder")) Object.assign(a, { fill: "#ffffff1f", color: INK.text, size: "10" })
	}
}
