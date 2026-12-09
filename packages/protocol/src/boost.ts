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

/**
 * Suffixes under which anyone can register a name, so a boost for one would cover every site under it.
 * Not the whole public suffix list: the common two-part ones, besides any single label.
 */
const SHARED_SUFFIXES = new Set([
	"co.uk",
	"org.uk",
	"ac.uk",
	"gov.uk",
	"com.au",
	"net.au",
	"org.au",
	"co.jp",
	"ne.jp",
	"co.nz",
	"com.br",
	"com.cn",
	"com.mx",
	"co.in",
	"co.za",
	"com.tr",
	"com.sg",
	"github.io",
	"gitlab.io",
	"pages.dev",
	"vercel.app",
	"netlify.app",
	"herokuapp.com",
	"appspot.com",
	"web.app",
	"blogspot.com",
])

/**
 * Whether a boost may be for `host`: a name under a domain, `localhost` or an IP address, never a bare
 * top-level domain (`com`) or a shared suffix (`co.uk`), which would cover every site under it.
 */
export const isBoostableHost = (host: string): boolean =>
	host === "localhost" ||
	/^\[[0-9a-f:.]+\]$/i.test(host) ||
	/^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
	(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host) && !SHARED_SUFFIXES.has(host))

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

/** What a change to a boost sets; a field left out keeps what the boost has. */
export const BoostChange = Schema.Struct({
	enabled: Schema.optionalKey(Schema.Boolean),
	css: Schema.optionalKey(Schema.String),
	js: Schema.optionalKey(Schema.String),
	zaps: Schema.optionalKey(Schema.Array(Schema.String)),
	font: Schema.optionalKey(BoostFont),
	colors: Schema.optionalKey(BoostColors),
	tint: Schema.optionalKey(BoostTint),
})
export type BoostChange = typeof BoostChange.Type

/** The boost with `change` made to it. */
export const changedBoost = (boost: Boost, change: BoostChange): Boost => ({
	...boost,
	enabled: change.enabled ?? boost.enabled,
	css: change.css ?? boost.css,
	js: change.js ?? boost.js,
	zaps: change.zaps ?? boost.zaps,
	font: change.font ?? boost.font,
	colors: change.colors ?? boost.colors,
	tint: change.tint ?? boost.tint,
})

/** The JavaScript a boost runs, which is none while it is off or has no boost. */
export const boostJsOf = (boost: Boost | undefined): string =>
	boost?.enabled === true ? boost.js.trim() : ""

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
