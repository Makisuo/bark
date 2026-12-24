/**
 * What Bark draws where a page goes (`app/Page.ts`): the panes of a split and the grip between them,
 * the start page with no tab open, a page that failed to load and one that is waking.
 * `Styles.ts` adds the recipes to its own and calls `stylePage` and `dressPage` for each part.
 */
import { SPLIT_GAP } from "@bark/protocol"
import type { Part } from "./Foot.ts"
import type { ShellStyle } from "./Styles.ts"
import { numberRow } from "./Wire.ts"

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

// Rune tints each SVG's two inks independently. In the sky, show the sun and clouds
// on light themes and the moon and stars on dark ones.
const illustration = new Map<string, Attributes>([
	["icon-unplugged-sky", { color: "#ffffff@0.8|#00000000", line: "#00000000|ink-text@0.62" }],
	["icon-unplugged-hills", { color: "ink-accent@0.1", line: "ink-accent@0.18" }],
	["icon-unplugged-cable", { color: "ink-text+ink-accent@0.68", line: "ink-accent", opacity: "0.78" }],
])

export const pageRecipes = {
	"split-panes": { layout: "row", expand: true, align: "stretch" },
	"split-pane": { expand: true, radius: 10 },
	"split-divider": { width: SPLIT_GAP, align: "center", justify: "center" },
	// The snapshot covers the centered title once the picture is ready.
	"split-drop-card": {
		layout: "row",
		align: "center",
		justify: "center",
		radius: 10,
		background: "palette",
		foreground: "text",
		weight: 600,
		shadow: "palette",
	},
	"split-drop-preview": { layout: "row", justify: "center", align: "center", weight: 600 },
	"split-drop-hint": { layout: "row", justify: "center", align: "center", weight: 600 },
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
	"page-waking": { expand: true, radius: 10 },
	"page-waking-line": { height: 2 },
	"page-problem": {
		expand: true,
		radius: 10,
		justify: "center",
	},
	"page-problem-message": { align: "center", gap: 8, inset: [8, 16, 8, 16] },
	"page-problem-title": { size: 23, leading: 29 / 23, weight: 700, tracking: -0.42, margin: [4, 0, 0, 0] },
	"page-problem-detail": { size: 14, leading: 20 / 14 },
	"page-problem-code": { size: 11, leading: 16 / 11, margin: [10, 0, 0, 0] },
	"page-problem-button": {
		layout: "row",
		align: "center",
		justify: "center",
		gap: 7,
		height: 40,
		inset: [0, 23, 0, 20],
		margin: [16, 0, 0, 0],
		radius: 20,
		corners: "round",
		background: "accent",
		foreground: "palette",
		shadow: "card",
		size: 14,
		weight: 600,
	},
} satisfies Record<string, ShellStyle>

/** The part's own recipe, where its state or where it sits changes the rule. */
export const stylePage = ({ tag, has, inside, closest, top }: Part, recipe: Recipe) => {
	// `.split-panes.vertical`: a stacked split, its panes top to bottom with a divider across each gap.
	if (has("split-panes") && has("vertical")) recipe.layout = "column"
	if (has("split-divider") && inside("vertical")) {
		delete recipe.width
		recipe.height = SPLIT_GAP
	}
	// A stacked pane can be only 220 points high. Keep the retry action and code together.
	if (has("page-problem-message") && closest("vertical", 3)) {
		recipe.gap = 4
		recipe.inset = [4, 16, 4, 16]
	}
	if (inside("page-problem-message") && closest("vertical", 4)) {
		if (has("page-problem-title"))
			Object.assign(recipe, { size: 20, leading: 1.25, margin: [0, 0, 0, 0] })
		if (has("page-problem-button")) recipe.margin = [8, 0, 0, 0]
		if (has("page-problem-code")) recipe.margin = [4, 0, 0, 0]
	}
	// With no page-coloured bar over it the start page is a card of its own, framed on the theme.
	if (has("empty-page") && !top) recipe.shadow = "page"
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
	if (has("split-drop-image"))
		Object.assign(attrs, { pin: numberRow("pin", [0, 0, 0, 0]), fit: "cover", radius: "10" })
	if (tag === "text" && inside("split-drop-card"))
		Object.assign(attrs, { "margin-left": "18", "margin-right": "18" })
	// A pill round one line of the 13 point face at the root's 1.3, padded by 8 and 14.
	if (tag === "text" && (inside("split-drop-hint") || inside("split-drop-preview")))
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
	if (has("page-waking-snapshot")) Object.assign(attrs, { pin: numberRow("pin", [0, 0, 0, 0]) })
	// `.page-waking-line`: a light that crosses the top edge while the page comes back.
	if (has("page-waking-line"))
		Object.assign(attrs, {
			pin: numberRow("pin", [0, 0, 0, null]),
			shimmer: `${ink}accent 0.25 0.5 0.75 1.1`,
		})
	// Center the message when it fits, but keep both ends reachable in a short split pane.
	if (has("page-problem-message"))
		Object.assign(attrs, { width: "100%", shrink: "1", scroll: "1", scrollBar: "1" })
	// The scenery uses a 264 × 128 viewBox. Position Bark’s own square mark on its baseline.
	if (has("page-problem-art") || inside("page-problem-art")) {
		const scale = has("compact") || inside("compact") ? 0.625 : 1
		if (has("mark")) {
			attrs.glyph = "mark-full"
			attrs.width = attrs.height = String(112 * scale)
			attrs.pin = numberRow("pin", [102 * scale, 13 * scale, null, null])
			attrs.color = "ink-accent"
		} else {
			attrs.width = String(264 * scale)
			attrs.height = String(128 * scale)
			if (attrs.glyph) Object.assign(attrs, { pin: "0 0 - -" }, illustration.get(attrs.glyph))
		}
	}
	if (tag === "text" && inside("page-problem-title")) Object.assign(attrs, { wrap: "1", centerText: "1" })
	if (tag === "text" && inside("page-problem-detail"))
		Object.assign(attrs, { wrap: "1", centerText: "1", pretty: "340", color: "ink-text@0.75" })
	if (tag === "text" && inside("page-problem-code"))
		Object.assign(attrs, {
			wrap: "1",
			centerText: "1",
			anywhere: "1",
			family: "mono",
			color: "ink-text@0.6",
		})
	if (inside("page-problem-button") && has("icon-reload"))
		Object.assign(attrs, { width: "17", height: "17" })
	if (has("page-problem-button"))
		Object.assign(attrs, {
			pressScale: "0.96",
			hover: "ink-text@0.07",
			press: "ink-text@0.13",
			focusRing: numberRow("focusRing", [2, -2], "ink-palette"),
		})
}
