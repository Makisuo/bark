/**
 * Boosts, as in Arc: what a person changes about a site for themselves. Each is for one site (a host and
 * its subdomains) and holds their own CSS and JavaScript, the elements they zapped, and three quick
 * settings: the font, the colours and a tint over the page. A boost can be turned off and kept.
 */
import { Schema } from "effect"

export const BoostId = Schema.String.pipe(Schema.brand("BoostId"))
export type BoostId = typeof BoostId.Type

/** The page's text in one family instead of the site's own; `Original` keeps the site's. */
export const BoostFont = Schema.Literals(["Original", "Sans", "Serif", "Mono", "Rounded"])
export type BoostFont = typeof BoostFont.Type

export const BOOST_FONTS: ReadonlyArray<BoostFont> = BoostFont.literals

/**
 * The page's colours: as they are, turned dark (inverted, with pictures and video turned back), grey or
 * sepia.
 */
export const BoostColors = Schema.Literals(["Original", "Dark", "Grayscale", "Sepia"])
export type BoostColors = typeof BoostColors.Type

export const BOOST_COLORS: ReadonlyArray<BoostColors> = BoostColors.literals

/** A colour washed over the whole page, or none. */
export const BoostTint = Schema.Literals(["None", "Rose", "Amber", "Lime", "Sky", "Violet"])
export type BoostTint = typeof BoostTint.Type

export const BOOST_TINTS: ReadonlyArray<BoostTint> = BoostTint.literals

export const Boost = Schema.Struct({
	id: BoostId,
	/** The site: a host without `www.`, which also covers its subdomains. */
	host: Schema.String,
	/** Off, it is kept and does nothing to the site. */
	enabled: Schema.Boolean,
	css: Schema.String,
	/** Run in the page's own world, in every frame of the site, when its document is ready. */
	js: Schema.String,
	/** CSS selectors of the elements zapped away, which are hidden for good. */
	zaps: Schema.Array(Schema.String),
	font: BoostFont,
	colors: BoostColors,
	tint: BoostTint,
})
export type Boost = typeof Boost.Type

/** An http or https URL's host, after any user name and before its port. */
const HTTP_HOST = /^https?:\/\/(?:[^/?#@]*@)?(\[[^\]/]*\]|[^/?#:]*)/i

/**
 * The site a page's boost is kept under: its host without `www.`, for http and https pages only, or
 * `null` for a page that has none (`about:blank`, a file, the browser's own pages).
 */
export const boostHostOf = (url: string): string | null => {
	const hostname = HTTP_HOST.exec(url.trim())?.[1]?.toLowerCase().replace(/\.$/, "")
	if (hostname === undefined || hostname === "") return null
	return hostname.startsWith("www.") ? hostname.slice(4) : hostname
}

/** Whether `host` is the boost's site or one of its subdomains. */
const coversHost = (site: string, host: string) => host === site || host.endsWith(`.${site}`)

/**
 * The boost for a page: the one for its site, or for the closest parent domain that has one (a boost
 * for `mail.example.com` before one for `example.com`).
 */
export const boostFor = (boosts: ReadonlyArray<Boost>, url: string): Boost | undefined => {
	const host = boostHostOf(url)
	if (host === null) return undefined
	return boosts
		.filter((boost) => coversHost(boost.host, host))
		.toSorted((a, b) => b.host.length - a.host.length)[0]
}

/** A boost that changes nothing yet, for `host`. */
export const emptyBoost = (id: BoostId, host: string): Boost => ({
	id,
	host,
	enabled: true,
	css: "",
	js: "",
	zaps: [],
	font: "Original",
	colors: "Original",
	tint: "None",
})
