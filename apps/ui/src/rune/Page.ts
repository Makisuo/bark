/**
 * What Bark draws where a page goes (`app/Page.ts`): the panes of a split and the grip between them,
 * the start page with no tab open, a page that failed to load and one that is waking. Every size is
 * the one the retired web stylesheet gave the same part. `Styles.ts` adds the recipes to its own
 * and calls `stylePage` and `dressPage` for each part.
 */
import { SPLIT_GAP } from "@bark/protocol"
import type { Part } from "./Foot.ts"
import type { ShellStyle } from "./Styles.ts"

type Attributes = Record<string, string>
type Recipe = { -readonly [K in keyof ShellStyle]: ShellStyle[K] }

/** `.empty-search`, `.empty-reopen`: a row across the start page. */
const row: ShellStyle = {
	layout: "row",
	gap: 10,
	inset: [0, 10, 0, 14],
	radius: 11,
	foreground: "muted",
	hoverForeground: "text",
}
/** `.page-problem`'s `h2` and `p` keep the margins a browser gives them, an em and 0.83 of one. */
const lines = (size: number, line: number, margin: number): ShellStyle => ({
	size,
	leading: line / size,
	margin: [margin, 0, margin, 0],
})

export const pageRecipes = {
	"split-panes": { layout: "row", expand: true, align: "stretch" },
	"split-pane": { expand: true, radius: 10 },
	"split-divider": { width: SPLIT_GAP, align: "center", justify: "center" },
	// `.split-drop-full`: it spans the page to put its words, which carry the pill, in the middle.
	"split-drop-full": { layout: "row", justify: "center", align: "center" },
	"empty-page": {
		expand: true,
		justify: "center",
		align: "center",
		padding: 24,
		radius: 10,
		foreground: "text",
	},
	"empty-start": { align: "center" },
	"empty-title": { foreground: "muted", size: 15, weight: 500, margin: [0, 0, 22, 0] },
	"empty-search": { ...row, height: 44, background: "hover", hover: "pressed" },
	"empty-reopen": { ...row, height: 36, margin: [6, 0, 0, 0], hover: "hover", size: 13 },
	"empty-search-label": { expand: true },
	"empty-reopen-label": { expand: true },
	"empty-search-keys": { layout: "row", gap: 3 },
	"page-waking": { expand: true, radius: 10, corners: "round" },
	"page-waking-line": { height: 2 },
	"page-problem": {
		expand: true,
		padding: 24,
		radius: 10,
		corners: "round",
		justify: "center",
		align: "center",
		gap: 8,
	},
	"page-problem-title": { ...lines(18, 24, 15), weight: 700 },
	"page-problem-detail": { ...lines(13, 18, 13), foreground: "muted" },
	"page-problem-code": { ...lines(11, 16, 11), foreground: "muted" },
	"page-problem-button": {
		layout: "row",
		justify: "center",
		height: 32,
		inset: [0, 16, 0, 16],
		margin: [8, 0, 0, 0],
		radius: 10,
		background: "accent",
		foreground: "palette",
		size: 13,
		weight: 600,
	},
} satisfies Record<string, ShellStyle>

/** The part's own recipe, where its state or where it sits changes the rule. */
export const stylePage = ({ tag, has, inside, top }: Part, recipe: Recipe) => {
	// `.split-panes.vertical`: a stacked split, its panes top to bottom with a divider across each gap.
	if (has("split-panes") && has("vertical")) recipe.layout = "column"
	if (has("split-divider") && inside("vertical")) {
		delete recipe.width
		recipe.height = SPLIT_GAP
	}
	// With no page-coloured bar over it the start page is a card of its own, framed on the theme.
	if (has("empty-page")) {
		recipe.corners = "round"
		if (!top) recipe.shadow = "page"
	}
	if (tag === "kbd" && inside("empty-search-keys"))
		Object.assign(recipe, {
			height: 20,
			inset: [0, 4, 0, 4],
			radius: 5,
			background: "hover",
			foreground: "muted",
			size: 11,
			justify: "center",
			align: "center",
		} satisfies ShellStyle)
}

/** What a recipe cannot say: mixes of the ink, places out of flow, and motion. */
export const dressPage = ({ tag, has, inside, ink }: Part, attrs: Attributes) => {
	// `.split-divider::after`: a grip in the middle of the gap, shown under the pointer.
	if (has("split-divider")) attrs.grip = inside("vertical") ? "36 2 ink-muted" : "2 36 ink-muted"
	if (has("split-drop-full")) attrs.pin = "0 0 0 0"
	// A pill round one line of the 13 point face at the root's 1.3, padded by 8 and 14.
	if (tag === "text" && inside("split-drop-full"))
		Object.assign(attrs, {
			fill: "ink-palette",
			color: "ink-text",
			shadow: "palette",
			radius: "16.5",
			corners: "round",
			"padding-top": "8",
			"padding-bottom": "8",
			"padding-left": "14",
			"padding-right": "14",
		})
	if (has("empty-page")) attrs.fill = "surface"
	// `margin-bottom: 8vh`: a little above the middle, where the eye lands on an empty page.
	if (has("empty-start")) Object.assign(attrs, { width: "100%", maxWidth: "420", rise: "8" })
	if (has("mark") && inside("empty-start"))
		Object.assign(attrs, { width: "44", height: "44", color: "ink-accent", "margin-bottom": "14" })
	if (has("empty-search") || has("empty-reopen"))
		Object.assign(attrs, { width: "100%", pressScale: "0.985" })
	// `.empty-search:hover { background }` takes the place of its fill, and is not laid over it.
	if (has("empty-search") && attrs.hover) {
		attrs.hoverFill = attrs.hover
		delete attrs.hover
	}
	if (tag === "kbd" && inside("empty-search-keys")) attrs.minWidth = "20"

	// A sleeping or failed page lies under a tint of the ink (`color-mix(var(--text) 5%)`).
	if (has("page-waking") || has("page-problem")) attrs.fill = "ink-text@0.05"
	if (has("page-waking")) attrs.clip = "1"
	if (has("page-waking-snapshot")) Object.assign(attrs, { pin: "0 0 0 0" })
	// `.page-waking-line`: a light that crosses the top edge while the page comes back.
	if (has("page-waking-line"))
		Object.assign(attrs, { pin: "0 0 0 -", shimmer: `${ink}accent 0.25 0.5 0.75 1.1` })
	if (tag === "text" && inside("page-problem-title")) Object.assign(attrs, { wrap: "1", centerText: "1" })
	// `max-width: 36ch`: 36 of the 13 point face's zero, which the web sets 8.425 wide.
	if (tag === "text" && inside("page-problem-detail"))
		Object.assign(attrs, { wrap: "1", centerText: "1", pretty: "303.3" })
	if (tag === "text" && inside("page-problem-code"))
		Object.assign(attrs, { wrap: "1", centerText: "1", anywhere: "1", family: "mono" })
	if (has("page-problem-button"))
		Object.assign(attrs, { pressScale: "0.97", focusRing: "2 -2 ink-palette" })
}
