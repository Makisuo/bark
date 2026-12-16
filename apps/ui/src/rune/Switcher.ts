/**
 * The tab switcher (`TabSwitcher.ts`, ⌃⇥) in Arc's measures (RE § Tab switcher, Arc 1.170): a panel centred on the
 * whole window, 16.5 points in at the sides and 16 at the top and bottom, with corners of about 26; cards 180 × 158
 * on a 182 pitch, each a thumbnail 158 × 105 at (11.5, 12) with corners of 6.5 over a row of the favicon (16) and the
 * title (14 points, medium) 8 points after it. The selected card is a grey over the panel, its corners about 8.
 */
import type { Node } from "./Host.ts"
import { nativeStyle, type ShellStyle } from "./Styles.ts"

type Size = { width: number; height: number }
type Attrs = Record<string, string>

export const SWITCHER = {
	side: 16.5,
	top: 16,
	card: { width: 180, height: 158, pitch: 182 },
	thumb: { width: 158, height: 105, left: 11.5, top: 12 },
} as const

const part = (style: ShellStyle, extra: Attrs = {}): Attrs => ({ ...nativeStyle(style, false), ...extra })

const recipes = new Map<string, Attrs>(
	Object.entries({
		"tab-switcher": part({
			layout: "row",
			gap: SWITCHER.card.pitch - SWITCHER.card.width,
			inset: [SWITCHER.top, SWITCHER.side, SWITCHER.top, SWITCHER.side],
			radius: 26,
			background: "palette",
			shadow: "palette",
			ring: "line",
		}),
		"tab-switcher-card": part({
			layout: "column",
			width: SWITCHER.card.width,
			height: SWITCHER.card.height,
			inset: [SWITCHER.thumb.top, SWITCHER.thumb.left, 0, SWITCHER.thumb.left],
			gap: 0,
			radius: 8,
		}),
		"tab-switcher-thumb": part(
			{
				layout: "row",
				justify: "center",
				width: SWITCHER.thumb.width,
				height: SWITCHER.thumb.height,
				radius: 6.5,
				background: "key",
				shadow: "card",
			},
			{ clip: "1" },
		),
		"tab-switcher-fallback": part({ layout: "row", justify: "center", width: 32, height: 32, radius: 8 }),
		"tab-switcher-label": part({
			layout: "row",
			gap: 8,
			// As wide as the thumbnail, so the title has room to grow into and is cut short only past it.
			width: SWITCHER.thumb.width,
			height: 41,
			inset: [0, 2, 0, 2],
			size: 14,
			weight: 500,
		}),
		"tab-switcher-title": part({ expand: true }),
	} satisfies Record<string, Attrs>),
)

/** What the switcher's parts take; `a` already holds the shared recipes'. Whether the part was one of them. */
export function switcherStyle(n: Node, a: Attrs, { width: w, height: h }: Size): boolean {
	const classes = n.style?.classes ?? []
	const has = (name: string) => classes.includes(name)
	if (has("tab-switcher-backdrop")) {
		Object.assign(a, { absolute: "1", left: "0", top: "0", width: "100%", height: "100%" })
		delete a.fill
		return true
	}
	let matched = false
	for (const name of classes) {
		const recipe = recipes.get(name)
		if (!recipe) continue
		if (n.tag === "button")
			for (const side of ["top", "right", "bottom", "left"]) delete a["padding-" + side]
		Object.assign(a, recipe)
		matched = true
	}
	if (has("tab-switcher")) {
		// Centred on the whole window, sidebar and all, at whole points.
		const count = Math.max(1, n.children.length)
		const width =
			2 * SWITCHER.side + count * SWITCHER.card.pitch - (SWITCHER.card.pitch - SWITCHER.card.width)
		const height = 2 * SWITCHER.top + SWITCHER.card.height
		Object.assign(a, {
			absolute: "1",
			panel: "1",
			width: String(width),
			height: String(height),
			left: String(Math.max(0, Math.round((w - width) / 2))),
			top: String(Math.max(0, Math.round((h - height) / 2))),
		})
	}
	// The selected card is a grey over the panel, light or dark (the sidebar's lit row), not the shared selection's
	// line: the theme's hover colour is a white the light panel hides.
	if (has("tab-switcher-card")) {
		delete a.press
		if (has("selected")) a.fill = "#00000012|#ffffff1c"
		else delete a.fill
	}
	if (n.tag === "img" && n.parent?.has("tab-switcher-thumb"))
		Object.assign(a, { width: "100%", height: "100%", fit: "cover", fitAt: "top" })
	if (has("favicon") && n.parent?.has("tab-switcher-fallback"))
		Object.assign(a, { width: "32", height: "32" })
	if (has("favicon") && n.parent?.has("tab-switcher-label")) Object.assign(a, { width: "16", height: "16" })
	return matched
}
