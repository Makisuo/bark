/**
 * The sidebar's foot (`App.ts`, `app/Media.ts`): the agent's bar, the update's line, the media players
 * and the bottom bar. Every size is the one in the rule for the same part in `web/styles.css`.
 * `Styles.ts` adds the recipes to its own and calls `styleFoot` and `dressFoot` for each part.
 */
import type { ShellStyle } from "./Styles.ts"

type Attributes = Record<string, string>
type Recipe = { -readonly [K in keyof ShellStyle]: ShellStyle[K] }
/** One part as `compileStyles` sees it: its tag, its classes and its parent's. */
export interface Part {
	readonly tag: string
	readonly has: (name: string) => boolean
	/** Whether its parent has the class. */
	readonly inside: (name: string) => boolean
	/** The classes of the nearest of its `levels` ancestors that has `name`. */
	readonly closest: (name: string, levels: number) => ReadonlyArray<string> | undefined
	/** Whether the address is in the top bar, which then frames the page. */
	readonly top: boolean
	/** The role prefix of what the part is drawn on: `bar-` on the page's colour, `ink-` on the theme's. */
	readonly ink: string
}

/** `.bucket`, `.feedback-button`, `.space`: the bottom bar's buttons share one size. */
const button: ShellStyle = {
	layout: "row",
	width: 28,
	height: 28,
	justify: "center",
	radius: 7,
	foreground: "muted",
	hover: "hover",
	hoverForeground: "text",
}

/** `--media-card`, `--media-peek` and `--media-gap`: a player's height, and how the stack piles and fans. */
const MEDIA_PILE = "116 8 6"
/** What the players fade by for each one in front of them, and the shadow they fan out under. */
const MEDIA_FADE = "0.28"
// `--site-edge` at 0.6 is Bark's `#421e0c1f`, in the theme's hue.
const MEDIA_LIFT = "6 18 edge@0.6|#0000004d"
/** `.bottom-bar`: the downloads and feedback at its start are this much wider than the plus at its end. */
const BAR_LEAD = 28

export const footRecipes = {
	"agent-bar": {
		layout: "row",
		height: 32,
		gap: 8,
		inset: [0, 6, 0, 8],
		margin: [4, 0, 4, 0],
		radius: 9,
		foreground: "text",
		size: 12,
	},
	"agent-label": { expand: true },
	"agent-stop": {
		layout: "row",
		justify: "center",
		height: 22,
		inset: [0, 10, 0, 10],
		radius: 6,
		background: "accent",
		foreground: "palette",
		weight: 600,
		hover: "text",
	},
	"update-bar": {
		layout: "row",
		gap: 8,
		inset: [0, 10, 0, 10],
		margin: [4, 0, 4, 0],
		radius: 9,
		foreground: "muted",
		size: 12,
	},
	"update-label": { expand: true },
	"update-version": { foreground: "muted", weight: 400, numeric: "tabular" },
	"media-stack": { margin: [4, 0, 4, 0] },
	// The head, the timeline and the controls, 40, 14 and 30 tall, inside 10 of padding.
	"media-player": { gap: 6, padding: 10, height: 116, radius: 12, shadow: "card" },
	"media-head": { layout: "row", gap: 4, height: 40 },
	"media-open": { layout: "row", gap: 10, expand: true },
	"media-artwork": { width: 40, height: 40 },
	"media-tile": { radius: 7, align: "center", justify: "center", foreground: "muted" },
	"media-icon": { width: 20, height: 20, radius: 5 },
	// The tile's own size: a picture is resampled to the part it is shown in.
	"media-haze": { width: 40, height: 40 },
	"media-art": { width: 40, height: 40 },
	"media-text": { expand: true, gap: 1 },
	"media-title": { size: 12.5, weight: 600, leading: 16 / 12.5 },
	"media-byline": { size: 11.5, foreground: "muted", leading: 15 / 11.5 },
	"media-close": { ...button, width: 22, height: 22, radius: 11, reveal: true },
	"media-timeline": { layout: "row", gap: 8, height: 14 },
	// Wide enough for `-59:59`, so the bar does not move as the time counts.
	"media-time": { layout: "row", width: 36, size: 10.5, foreground: "muted", numeric: "tabular" },
	// The thumb's height, so the row centres the bar on the times.
	"media-seek": { expand: true, height: 9 },
	"media-live": { size: 10.5, weight: 600, foreground: "accent" },
	"media-controls": { layout: "row", gap: 4, height: 30, justify: "center" },
	"media-button": { ...button, width: 30, height: 30, radius: 8 },
	// The rule's box less its border, which is drawn round it.
	"media-bars": {
		layout: "row",
		gap: 1.5,
		height: 14,
		inset: [3, 3.5, 3, 3.5],
		radius: 5,
		background: "accent",
	},
	"bottom-bar": { layout: "row", height: 40, gap: 4, inset: [0, 2, 0, 2] },
	"bottom-start": { layout: "row" },
	bucket: { ...button, press: "pressed" },
	"feedback-button": { ...button, press: "pressed" },
	spaces: { layout: "row", gap: 2, expand: true },
	space: button,
} satisfies Record<string, ShellStyle>

/** The part's own recipe, where its state or where it sits changes the rule. */
export const styleFoot = ({ tag, has, inside, closest }: Part, recipe: Recipe) => {
	// A sidebar under 212 (`.narrow-sidebar`) has no room for the track buttons under the card's middle
	// and mute at its edge: they give mute its room instead.
	if (has("media-controls") && closest("narrow-sidebar", 16)) recipe.inset = [0, 34, 0, 0]
	// `.update-bar.ready`: Restart to Update is a card to press.
	if (has("update-bar") && has("ready"))
		Object.assign(recipe, {
			background: "card",
			shadow: "card",
			foreground: "text",
			weight: 600,
			hover: "hover",
			press: "pressed",
		} satisfies ShellStyle)
	if (has("update-bar") && has("failed")) recipe.inset = [7, 10, 7, 10]
	if (has("media-button") && has("primary"))
		Object.assign(recipe, { width: 30, radius: 15, foreground: "text" })
	if (has("media-time") && has("remaining")) recipe.justify = "end"
	if (has("bucket") && has("busy")) recipe.foreground = "accent"
	if ((has("bucket") || has("feedback-button")) && has("open")) recipe.foreground = "text"
	// `.new-button.open`: the plus sits on a pressed square while its menu is open.
	if (has("new-button") && has("open")) Object.assign(recipe, { background: "pressed", foreground: "text" })
	if (has("space") && has("active")) {
		recipe.foreground = "accent"
		delete recipe.hoverForeground
	}
	if (has("space") && has("editing")) recipe.background = "hover"
	// A profile's own glyph takes its button's ink in the bottom bar, not the accent it has by its name.
	if (has("profile-glyph") && inside("space")) delete recipe.foreground
	// `prefers-reduced-motion` gives the bars their one still height, the only one drawn here.
	if (tag === "i" && inside("media-bars"))
		Object.assign(recipe, { width: 2, height: 4.8, radius: 1, background: "palette" })
}

/**
 * A class a part takes from its parent, where a rule reaches further down than a child:
 * `.media-player:not(.playing) .media-tile`, the pictures in it, and `.update-bar.failed`'s sentence.
 */
export const footContext = ({ has, inside }: Part): string | undefined => {
	if (
		(has("media-head") || has("media-open") || has("media-artwork") || has("media-tile")) &&
		inside("playing")
	)
		return "playing"
	if (has("update-label") && inside("failed")) return "failed"
	return undefined
}

/** What a recipe cannot say: mixes of the ink, places out of flow, and motion. */
export const dressFoot = ({ tag, has, inside, ink }: Part, attrs: Attributes) => {
	const tint = (share: number) => `${ink}text@${share}`
	if (has("agent-bar")) attrs.fill = `${ink}accent@0.14`
	if (has("agent-orb") && inside("agent-bar"))
		Object.assign(attrs, { width: "18", height: "18", radius: "9" })
	if (has("update-bar")) attrs.minHeight = "32"
	if (has("icon") && inside("update-bar")) {
		attrs.width = attrs.height = "14"
		// `.update-bar.busy .icon` turns, and the download's arrow breathes instead.
		if (inside("busy")) {
			if (has("icon-downloads")) attrs.breathe = "0.35 1.6"
			else attrs.turns = "1.2"
		}
	}
	// What went wrong is a sentence to read, not a label: it wraps.
	if (tag === "text" && inside("update-label") && inside("failed"))
		Object.assign(attrs, { wrap: "1", leading: "1.35" })

	if (has("media-stack"))
		Object.assign(attrs, {
			pile: MEDIA_PILE,
			pileFill: "ink-card solid",
			pileFade: MEDIA_FADE,
			pileLift: MEDIA_LIFT,
		})
	// The artwork and title go to the tab: they press in, with no box drawn round them.
	if (has("media-open")) {
		attrs.pressScale = "0.98"
		delete attrs.hover
		delete attrs.press
	}
	if (has("media-tile")) {
		Object.assign(attrs, { pin: "0 0 0 0", fill: tint(0.1), clip: "1", ring: ink + "line" })
		// `.media-player:not(.playing) .media-tile`: a paused player's picture dims.
		if (!inside("playing")) attrs.opacity = "0.9"
	}
	// `.media-tile::before`: the tab's icon over the whole tile, blurred to a colour.
	if (has("media-haze"))
		Object.assign(attrs, { pin: "0 0 0 0", fit: "cover", scale: "1.6", blur: "7", opacity: "0.6" })
	// `.media-tile::after`: the artwork over the icon, fetched by the host large enough to cover it.
	if (has("media-art")) Object.assign(attrs, { pin: "0 0 0 0", fit: "cover", remote: "256" })
	// `saturate(1.4)` on the blur, and `saturate(0.6)` on all of a paused player's tile.
	if (tag === "img" && inside("media-tile")) {
		const saturate = (has("media-haze") ? 1.4 : 1) * (inside("playing") ? 1 : 0.6)
		if (saturate !== 1) attrs.saturate = saturate.toFixed(2)
	}
	// `.media-bars`: over the artwork's corner, its border the card's own colour.
	if (has("media-bars"))
		Object.assign(attrs, { pin: "- - -3 -3", align: "end", shadows: "0 0 0 1.5 card-solid" })
	// A long title fades out, as a tab's does, over the 16 points the rule pads it with.
	if (tag === "text" && (inside("media-title") || inside("media-byline"))) attrs.fade = "16"
	if (has("media-button")) {
		Object.assign(attrs, { hover: tint(0.08), press: tint(0.13), pressScale: "0.96" })
		delete attrs.hoverColor
		if (has("primary")) Object.assign(attrs, { fill: tint(0.08), hover: tint(0.13), press: tint(0.18) })
		// Picture in Picture and mute keep to the card's edges, and the three track buttons stay under its
		// middle.
		if (has("start")) attrs.pin = "0 0 - -"
		if (has("end")) attrs.pin = "- 0 0 -"
		if (attrs.opacity) attrs.opacity = "0.3"
	}
	if (has("icon") && (inside("start") || inside("end"))) attrs.width = attrs.height = "15"
	if (has("media-close")) Object.assign(attrs, { hover: tint(0.08), press: tint(0.13) })
	if (has("icon") && inside("media-close")) attrs.width = attrs.height = "11"
	// A thin bar in the ink, its thumb small: where the media is, to drag.
	if (has("media-seek"))
		Object.assign(attrs, {
			range: attrs.value ?? "0",
			min: "0",
			step: "1",
			slider: "3 9",
			sliderFill: tint(0.72),
			sliderTrack: tint(0.14),
		})

	// `.space.drop-into`: the profile a dragged tab would go to, ringed as a folder taking a drop is.
	if (has("space") && has("drop-into"))
		Object.assign(attrs, { fill: "ink-accent@0.16", ring: "ink-accent", ringWidth: "1.5" })
	// `.bottom-bar`'s grid centres the profiles under the sidebar while its ends leave them the room.
	if (has("spaces")) attrs.offCentre = String(BAR_LEAD)
	// `.bucket.busy::after`: a ring 3 in from the button's edge, turning while the size is unknown.
	if (has("bucket") && has("busy")) {
		attrs.arcInset = "3"
		if (has("indeterminate")) attrs.spin = "0.9"
	}
	if (has("icon") && inside("busy") && inside("bucket")) attrs.width = attrs.height = "12"
	// `.space.active .profile-glyph`, `.profile-emoji`: the active profile's mark is a size up.
	if ((has("profile-glyph") || has("profile-emoji")) && inside("space")) {
		if (has("profile-glyph")) attrs.width = attrs.height = "15"
		else Object.assign(attrs, { size: "14", leading: "1" })
		attrs.scale = inside("active") ? "1.12" : "1"
		// `.space:not(.active) .profile-emoji`, and under the pointer (`.space:not(.active):hover`).
		if (has("profile-emoji") && !inside("active"))
			Object.assign(attrs, { opacity: "0.6", hoverOpacity: "0.9" })
		else delete attrs.opacity
	}
}

/**
 * How far round the bucket's ring a download has got, from `data-progress`, which is the node's
 * own and so not the cached style's to read.
 */
export const bucketRing = (progress: string | undefined) => String(Number(progress ?? 25) / 100)
