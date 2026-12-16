/**
 * A Little Arc's "Open in" menu (`LittleMoveMenu.ts`) as Rune draws it, to Arc 1.172's measures: a card
 * as wide as its view (244), its corners 12 round, a 46 tall search over 46 tall rows that scroll past
 * 350, each with a 26 tile 10 in and the name 13 semibold 46 in, and "No results" in 64.
 */
import {
	type BrowserState,
	LITTLE_MOVE_MENU_EMPTY,
	LITTLE_MOVE_MENU_HEADER,
	LITTLE_MOVE_MENU_LIST_MAX,
	LITTLE_MOVE_MENU_ROW,
} from "@bark/protocol"
import type { Node } from "./Host.ts"
import { FIELD_INKS } from "./Popovers.ts"
import { nativeStyle, type ShellStyle } from "./Styles.ts"

type Size = { width: number; height: number }
type Attributes = Record<string, string>

/** The tile's side and corner, and where the names and the search start. */
const TILE = { side: 26, radius: 6, x: 10 }
const TEXT_X = 46

const recipes = new Map<string, Attributes>(
	Object.entries({
		"little-move-search": {
			layout: "row",
			height: LITTLE_MOVE_MENU_HEADER,
			inset: [0, 12, 0, TILE.x + 5],
			gap: TEXT_X - TILE.x - 5 - 16,
		},
		"little-move-row": {
			layout: "row",
			height: LITTLE_MOVE_MENU_ROW,
			inset: [0, 10, 0, TILE.x],
			gap: TEXT_X - TILE.x - TILE.side,
			hover: "well-hover",
			press: "well-hover",
		},
		"little-move-tile": {
			layout: "row",
			justify: "center",
			width: TILE.side,
			height: TILE.side,
			radius: TILE.radius,
			background: "field",
			ring: "line",
			size: 12,
			weight: 600,
		},
		"little-move-name": { expand: true, size: 13, weight: 600 },
		"little-move-empty": {
			layout: "row",
			justify: "center",
			height: LITTLE_MOVE_MENU_EMPTY,
			foreground: "muted",
			size: 13,
		},
	} satisfies Record<string, ShellStyle>).map(([name, style]) => [name, nativeStyle(style, false)]),
)

/** What the panels' shared button recipe gives every button, which the rows replace. */
const BUTTON = ["hover", "press", "padding-top", "padding-right", "padding-bottom", "padding-left"] as const

/** A part of a Little Arc's "Open in" menu. `a` holds what the panels' shared recipes gave it. */
export function littleMoveStyle(
	n: Node,
	a: Attributes,
	{ width, height }: Size,
	_state: BrowserState | null,
) {
	const classes = n.style?.classes ?? []
	const has = (name: string) => classes.includes(name)
	if (has("little-move")) {
		// The view is the card: the shell fits it to the menu's rows.
		Object.assign(
			a,
			nativeStyle(
				{ width, height, background: "sheet", radius: 12, ring: "line", shadow: "site" },
				false,
			),
			{ panel: "1", gap: "0" },
		)
	}
	if (n.tag === "input" && n.parent?.has("little-move-search")) {
		Object.assign(a, FIELD_INKS, { grow: "1", size: "13" })
		delete a.fill
		delete a.radius
	}
	// In a Little Arc shorter than the menu, the shell fits the card to the window and the list gives way.
	if (has("little-move-list"))
		Object.assign(a, { scroll: "1", shrink: "1", maxHeight: String(LITTLE_MOVE_MENU_LIST_MAX) })
	if (has("little-move-row") && has("highlighted")) a.fill = "tile-hover"
	const named = classes.filter((name) => recipes.has(name))
	if (!named.length) return
	// Only the menu's own rows: the panels' other buttons keep their padding.
	if (has("little-move-row")) for (const key of BUTTON) delete a[key]
	for (const name of named) Object.assign(a, recipes.get(name))
	if (has("little-move-name")) Object.assign(a, { clip: "1", shrink: "1" })
}
