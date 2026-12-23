/**
 * Arc's link preview: the link under the pointer, in a dark capsule at the page's bottom left. On its own
 * it is the address without its scheme; while ⇧, ⌥ or ⌘ is held it says what a click will do instead
 * ("Open <the address> in Peek"), the address bright and the rest dim. The page reports the link and the
 * keys (`link-page.ts` in the shell) on `Channel.link`; the shell decides what a click does
 * (`linkClickOf`) and the UI words it (`linkPreviewWords`).
 *
 * The numbers are Arc 1.177's, as measured from it (Arc GitHub #689, #1771).
 */
import { Schema } from "effect"
import { hexOfHsl, hslOfHex } from "./color.ts"
import { Rect } from "./site.ts"
import type { ThemeColor } from "./theme.ts"

/** The keys held over a link, or on its click: ⇧, ⌥, ⌘ and ⌃. */
export const LinkKeys = Schema.Struct({
	shift: Schema.Boolean,
	alt: Schema.Boolean,
	meta: Schema.Boolean,
	ctrl: Schema.Boolean,
})
export type LinkKeys = typeof LinkKeys.Type

export const NO_LINK_KEYS: LinkKeys = { shift: false, alt: false, meta: false, ctrl: false }

/**
 * What Bark's link script says about a page's links (`link-page.ts`, in Bark's isolated world). `Hover`:
 * the pointer is over a link to `url`, or over none (`url` ""), with `keys` held. `Click`: a person clicked
 * a link with keys Bark answers itself (⇧, ⌥, ⌥⌘), and the script took the click from the engine, so the
 * shell opens it either way: as Bark answers it, or as the engine would have (`linkDefaultOf`). BOUNDARY:
 * the native host passes it on as it came; the shell decodes it. `top`: said from the page's top frame,
 * not an iframe's (absent, as from an iframe). `Gesture`: a person pressed a key in the page, or a form
 * in it was sent, once a document: a tab on its way to its first page (Air Traffic Control's redirect watch)
 * is the person's from then on.
 */
export const LinkReport = Schema.TaggedUnion({
	Hover: { url: Schema.String, keys: LinkKeys, top: Schema.optional(Schema.Boolean) },
	Click: { url: Schema.String, keys: LinkKeys, top: Schema.optional(Schema.Boolean) },
	Gesture: {},
	/** A trusted ⌘Z. An editor, composition or cancelled keydown keeps the press on the page. */
	Undo: { kept: Schema.Boolean },
})
export type LinkReport = typeof LinkReport.Type

/**
 * Where a click on the link goes with the keys held: Peek (⇧), Split View (⌥), a new tab behind (⌘) or in
 * front (⇧⌘), or a Little Arc (⌥⌘).
 */
export const LinkClick = Schema.Literals(["Peek", "SplitView", "NewTab", "NewTabFocused", "LittleArc"])
export type LinkClick = typeof LinkClick.Type

/** The link preview while the pointer is over a link in a page on screen. */
export const LinkPreview = Schema.Struct({
	url: Schema.String,
	/** What a click does with the keys held now, or `null` when it only follows the link. */
	click: Schema.NullOr(LinkClick),
	/** The page it is over, in the window: the capsule sits in its bottom left corner. */
	frame: Rect,
})
export type LinkPreview = typeof LinkPreview.Type

/** What the profile on screen can open a link in: the Private profile has neither Peek nor Little Arc. */
export interface LinkPlaces {
	readonly peek: boolean
	readonly littleArc: boolean
	readonly split: boolean
}

/** An http or https address with a host, as a link the page gave whole (`HTMLAnchorElement.href`). */
const WEB_ADDRESS = /^https?:\/\/[^/?#\s]+/i
/** A site's root and nothing more, its path the slash alone. */
const SITE_ROOT = /^https?:\/\/[^/?#\s]+\/$/i

const isWebAddress = (url: string) => WEB_ADDRESS.test(url)

/**
 * What a click on a link to `url` with `keys` does, when it is one the preview names. ⌃ makes any click a
 * right-click; ⌥⌘ is a Little Arc where there is one and Split View otherwise; ⌥ alone is Split View; ⌘ a
 * tab, in front with ⇧; ⇧ (and ⌥⇧) Peek. Where the tab has no Peek or Split View (Private, a Favorite, a
 * full split) Bark still answers the ⇧ or ⌥ click, with a tab in front. Web addresses only: a mail or
 * script link opens in none.
 */
export const linkClickOf = (url: string, keys: LinkKeys, places: LinkPlaces): LinkClick | null => {
	if (!isWebAddress(url) || keys.ctrl) return null
	const { shift, alt, meta } = keys
	if (alt && meta && !shift && places.littleArc) return "LittleArc"
	if (alt && !shift) return places.split ? "SplitView" : "NewTabFocused"
	if (meta) return shift ? "NewTabFocused" : "NewTab"
	// ⌥⇧ is Peek too: ⇧ decides.
	if (shift) return places.peek ? "Peek" : "NewTabFocused"
	return null
}

/**
 * Whether Bark answers a click with these keys itself, as the page's link script takes it from the engine
 * (`link-page.ts`): ⇧ (Peek), ⌥ (Split View) and ⌥⌘ (Little Arc), never with ⌃. A click the script says
 * it took with other keys is not one it took.
 */
export const answeredKeys = ({ shift, alt, meta, ctrl }: LinkKeys) =>
	!ctrl && ((shift && !meta) || (alt && !shift))

/**
 * What the engine does with a click Bark answers itself, as Bark does it for a click the script took that
 * the shell does not answer (too long after the press, or another just answered): ⌥ downloads the link,
 * ⌥⌘ opens a tab behind, as ⌘ does, and ⇧, whose window Bark has none of, a tab in front.
 */
export type LinkDefault = "Download" | "TabBehind" | "TabInFront"
export const linkDefaultOf = ({ alt, meta }: LinkKeys): LinkDefault =>
	alt ? (meta ? "TabBehind" : "Download") : "TabInFront"

/** A web address without its scheme, and without the slash that ends its path; anything else as it is. */
export const shortAddress = (url: string) => {
	if (!isWebAddress(url)) return url
	const rest = url.slice(url.indexOf("://") + 3)
	return rest.endsWith("/") && !rest.includes("?") && !rest.includes("#") ? rest.slice(0, -1) : rest
}

/** The whole address a held key names: as the page gave it, but a site's root without its slash. */
export const fullAddress = (url: string) => (SITE_ROOT.test(url) ? url.slice(0, -1) : url)

/** The preview's words: `emphasis` bright between the dim `lead` and `trail`. */
export interface LinkPreviewWords {
	readonly lead: string
	readonly emphasis: string
	readonly trail: string
}

const trailOf = {
	Peek: " in Peek",
	SplitView: " in Split View",
	NewTab: " in a new tab",
	NewTabFocused: " in a new tab and focus it",
	LittleArc: " in a Little Arc",
} satisfies Record<LinkClick, string>

export const linkPreviewWords = ({ url, click }: Pick<LinkPreview, "url" | "click">): LinkPreviewWords =>
	click === null
		? { lead: "", emphasis: "", trail: shortAddress(url) }
		: { lead: "Open ", emphasis: fullAddress(url), trail: trailOf[click] }

/** The capsule's fill when the space has no colour to speak of. */
const LINK_PREVIEW_NEUTRAL: ThemeColor = hexOfHsl({ h: 0, s: 0, l: 18 / 255 })

/**
 * The capsule's fill: the space colour's hue and saturation at HSL lightness 0.065, as Arc 1.177 draws it
 * (a yellow space #f7d459 measures (33, 26, 0)). A colour with next to no saturation is a neutral
 * near-black.
 */
export const linkPreviewFill = (spaceColor: ThemeColor | undefined): ThemeColor => {
	if (spaceColor === undefined) return LINK_PREVIEW_NEUTRAL
	const { h, s } = hslOfHex(spaceColor)
	return s <= 0.02 ? LINK_PREVIEW_NEUTRAL : hexOfHsl({ h, s, l: 0.065 })
}

/** The capsule, as Arc draws it: 24 tall, 12 point medium text 10 in from its ends, 6 in from the page's corner. */
export const LINK_PREVIEW_HEIGHT = 24
export const LINK_PREVIEW_PADDING = 10
export const LINK_PREVIEW_INSET = 6
export const LINK_PREVIEW_FONT_SIZE = 12
/** The dim words (Arc's 175/255 grey) and the bright address, on any fill. */
export const LINK_PREVIEW_DIM = "#afafaf"
export const LINK_PREVIEW_BRIGHT = "#ffffff"
