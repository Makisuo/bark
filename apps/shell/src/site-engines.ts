/**
 * Each profile saves site choices by stable adapter name. Unavailable adapters fall back to the
 * first installed engine. The shipping Chromium/WebKit combination also has a FairPlay policy.
 */
import { EngineName } from "@bark/engine"
import { Option, Schema } from "effect"
import { COUNTRY_SECOND_LEVEL } from "./link-sites.ts"
import { wholly } from "./recovery.ts"

/**
 * Amazon's storefronts that serve Prime Video under `/gp/video` and have Amazon Music: their players need
 * Verified Media Path in Chromium, and the rest of Amazon (shopping, Login with Amazon) stays in Chromium.
 */
const AMAZON_STORES: ReadonlyArray<string> = [
	"amazon.com",
	"amazon.co.uk",
	"amazon.de",
	"amazon.fr",
	"amazon.it",
	"amazon.es",
	"amazon.ca",
	"amazon.co.jp",
	"amazon.com.au",
	"amazon.in",
	"amazon.com.mx",
	"amazon.com.br",
]

/**
 * Sites that limit Chromium builds without Widevine's Verified Media Path to low resolutions, or refuse
 * them, and play in full through Safari's FairPlay. A rule is a host, which matches itself and its
 * subdomains, or a host and a path, which also needs the address's path to be that path or under it.
 * Players only, not whole domains: other sites send their "Sign in with Spotify/Tidal/Deezer" through
 * `accounts.spotify.com`, `login.tidal.com` and `connect.deezer.com`, and a sign-in has to finish in the
 * engine it started in.
 */
const DRM_SITES: ReadonlyArray<string> = [
	"open.spotify.com",
	"netflix.com",
	"primevideo.com",
	"disneyplus.com",
	"max.com",
	"hbomax.com",
	"tv.apple.com",
	"music.apple.com",
	"hulu.com",
	"peacocktv.com",
	"paramountplus.com",
	"listen.tidal.com",
	"www.deezer.com",
	"crunchyroll.com",
	"hotstar.com",
	"jiohotstar.com",
	// Seen refusing Chromium without Verified Media Path.
	"joyn.de",
	"joyn.at",
	"joyn.ch",
	"rakuten.tv",
	"v.qq.com",
	// Sky's and Peacock's platforms, which fail as Peacock does.
	"skyshowtime.com",
	"nowtv.com",
	"wowtv.de",
	"showmax.com",
	...AMAZON_STORES.map((store) => `${store}/gp/video`),
	...AMAZON_STORES.map((store) => `music.${store}`),
]

/**
 * Sites with protected films among ordinary videos: putting them in WebKit whole would take every page's
 * extensions for a few films, so their Widevine failing moves nothing on its own. A host matches itself and
 * its subdomains, apart from `except`.
 */
const MIXED_SITES: ReadonlyArray<{ readonly host: string; readonly except: ReadonlyArray<string> }> = [
	{ host: "youtube.com", except: ["music.youtube.com"] },
	{ host: "athome.fandango.com", except: [] },
]

const SiteEnginesJson = Schema.fromJsonString(
	Schema.Struct({
		// Keys are hosts (including bracketed IPv6) or site rules without a scheme.
		sites: Schema.Record(Schema.String.check(Schema.isPattern(/^[^:]+$|^\[.+\]$/)), EngineName),
		/** The sites among `sites` kept by Always (`alwaysInWebKit`) rather than chosen by hand. */
		asked: Schema.optionalKey(Schema.Array(Schema.String)),
	}),
)
const decodeSiteEngines = Schema.decodeUnknownOption(SiteEnginesJson)

/** The person's choices, by site (`siteOf`), over the defaults. */
export type SiteEngineChoices = ReadonlyMap<string, EngineName>

/** A profile's choices, and which of them Always made: those go first when there are too many. */
export interface SiteEngines {
	readonly choices: SiteEngineChoices
	readonly asked: ReadonlySet<string>
}

export const noSiteEngines: SiteEngines = { choices: new Map(), asked: new Set() }

export const savedSiteEngines = {
	name: "site-engines.json",
	/** BOUNDARY: the file as read from disk, or `undefined` when there is none. */
	read: (text: string | undefined): SiteEngines =>
		Option.match(decodeSiteEngines(text), {
			onNone: () => noSiteEngines,
			onSome: ({ sites, asked = [] }) => ({
				choices: new Map(Object.entries(sites)),
				asked: new Set(asked.filter((site) => Object.hasOwn(sites, site))),
			}),
		}),
	readable: wholly(decodeSiteEngines),
	write: ({ choices, asked }: SiteEngines) =>
		Schema.encodeSync(SiteEnginesJson)({ sites: Object.fromEntries(choices), asked: [...asked] }),
}

/** The default media policy for builds with Chromium and WebKit. */
export const bothEngines = ["Chromium", "WebKit"] as const

/** The address's host and path, lower-cased, of a web address; `undefined` for anything else. */
const webPartsOf = (url: string) => {
	if (!URL.canParse(url)) return undefined
	const { protocol, hostname, pathname } = new URL(url)
	if (protocol !== "https:" && protocol !== "http:") return undefined
	return { host: hostname.toLowerCase().replace(/\.$/, ""), path: pathname.toLowerCase() }
}

/** The language Amazon puts before a path: `/-/en/gp/video` is `/gp/video` read in English. */
const AMAZON_LANGUAGE = /^\/-\/[a-z]{2}(?:[_-][a-z]{2})?(?=\/)/

const underHost = (host: string, site: string) => host === site || host.endsWith(`.${site}`)
const underPath = (path: string, rule: string) => path === rule || path.startsWith(`${rule}/`)

/** The DRM rule the address falls under (`DRM_SITES`), if any. */
const drmRuleOf = (url: string) => {
	const parts = webPartsOf(url)
	if (parts === undefined) return undefined
	// Only Amazon's rules have a path.
	const path = parts.path.replace(AMAZON_LANGUAGE, "")
	return DRM_SITES.find((rule) => {
		const slash = rule.indexOf("/")
		return slash === -1
			? underHost(parts.host, rule)
			: underHost(parts.host, rule.slice(0, slash)) && underPath(path, rule.slice(slash))
	})
}

/** Whether the address is a page of a site with protected films among ordinary videos (`MIXED_SITES`). */
export const isMixedSite = (url: string) => {
	const parts = webPartsOf(url)
	return (
		parts !== undefined &&
		MIXED_SITES.some(
			({ host, except }) =>
				underHost(parts.host, host) && !except.some((excepted) => underHost(parts.host, excepted)),
		)
	)
}

/** The engine Bark picks for the address before the person chooses. */
export const defaultEngineOf = (url: string): EngineName =>
	drmRuleOf(url) === undefined ? "Chromium" : "WebKit"

/**
 * What a choice is kept under: the DRM rule the address falls under (`netflix.com` for
 * `www.netflix.com`, `max.com` for `play.max.com`, `amazon.com/gp/video` so a choice for Prime Video leaves
 * Amazon's shop alone), else the host without `www.`. Empty for an address that is no web page's.
 */
export const siteOf = (url: string) => drmRuleOf(url) ?? webPartsOf(url)?.host.replace(/^www\./, "") ?? ""

/**
 * The person's choice for the address, if any: the DRM rule's it falls under, else the nearest of its host
 * and the domains above it, so a choice for `soundcloud.com` holds for `m.soundcloud.com` too.
 */
const choiceOf = (choices: SiteEngineChoices, url: string): EngineName | undefined => {
	const rule = drmRuleOf(url)
	if (rule !== undefined) return choices.get(rule)
	const site = siteOf(url)
	const own = choices.get(site)
	// An address (`127.0.0.1`, `[::1]`) or a single name (`localhost`) has no domain above it.
	if (own !== undefined || /^[\d.]+$|:/.test(site)) return own
	const labels = site.split(".")
	for (let from = 1; from < labels.length - 1; from++) {
		const chosen = choices.get(labels.slice(from).join("."))
		if (chosen !== undefined) return chosen
	}
	return undefined
}

/**
 * The engine the address's pages open in, of those the platform has (`available`, the browser's own
 * first): the site's rule, or the browser's engine where the rule names one the platform lacks.
 */
export const engineOf = (
	choices: SiteEngineChoices,
	url: string,
	available: readonly [EngineName, ...Array<EngineName>],
): EngineName => {
	const wanted =
		choiceOf(choices, url) ?? (available[0] === "Chromium" ? defaultEngineOf(url) : available[0])
	return available.includes(wanted) ? wanted : available[0]
}

/** A path's part, or a host's first label, that names a step of signing in or up. */
const SIGN_IN_STEP =
	/^(?:sign-?(?:in|up)|log-?(?:in|on)|register|registration|auth|authorize|oauth2?|sso|callback)$/

/**
 * Whether a Chromium page that went to the address by itself (a link, a redirect) belongs in WebKit: a
 * listed service's, unless the person keeps that service in Chromium. A site chosen for WebKit by hand moves
 * nothing here: it may be one other sites sign in through, and a sign-in has to finish where it started.
 */
export const leadsToWebKit = (choices: SiteEngineChoices, url: string) =>
	drmRuleOf(url) !== undefined && engineOf(choices, url, bothEngines) === "WebKit"

/** Whether the address is a step of signing in or up (`/gp/video/signup`, `auth.max.com`), by its words. */
export const isSignInStep = (url: string) => {
	const parts = webPartsOf(url)
	if (parts === undefined) return false
	const [first = ""] = parts.host.split(".")
	return [first, ...parts.path.split("/")].some((part) => SIGN_IN_STEP.test(part))
}

/**
 * Tab and site actions cycle independently in registration order.
 */
export const nextEngine = (available: readonly [EngineName, ...Array<EngineName>], current: EngineName) =>
	available[available.indexOf(current) + 1] ?? available[0]

export const toggledEngine = (
	engines: SiteEngines,
	url: string,
	available: readonly [EngineName, ...Array<EngineName>] = bothEngines,
): SiteEngines => {
	const site = siteOf(url)
	if (site === "") return engines
	const choices = new Map(engines.choices)
	const asked = new Set(engines.asked)
	const chosen = nextEngine(available, engineOf(engines.choices, url, available))
	// Chosen by hand now, whatever kept it before.
	choices.delete(site)
	asked.delete(site)
	if (
		chosen === "WebKit" &&
		engineOf(noSiteEngines.choices, url, available) === "WebKit" &&
		drmRuleOf(url) !== undefined
	)
		return { choices, asked }
	choices.set(site, chosen)
	return capped({ choices, asked }, site)
}

/**
 * What the shell may offer when a Chromium page at the address says its Widevine failed (`browser.ts`),
 * which it only ever offers, never does unasked:
 * - `Always`: the page in WebKit this time, or the site's pages in WebKit from now on in the profile.
 * - `Once`: only the page this time: in the Private profile, which keeps nothing; for a mixed site, whose
 *   other pages play in Chromium; and for a site that opens in WebKit already, whose page came to Chromium
 *   by a link or a redirect, or was open before the site moved; and for a shared-hosting domain's own
 *   page (`github.io`), whose Always would move every site under it.
 * - `None`: nothing, for an address that is no web page's, or a site the person keeps in Chromium.
 */
export type WidevineOffer = "Always" | "Once" | "None"

export const widevineOffer = (
	choices: SiteEngineChoices,
	url: string,
	from: { readonly private: boolean },
): WidevineOffer => {
	if (siteOf(url) === "" || choiceOf(choices, url) === "Chromium") return "None"
	if (from.private || isMixedSite(url) || engineOf(choices, url, bothEngines) === "WebKit") return "Once"
	// A shared-hosting domain's own page (`github.io`): keeping it would move every site under it.
	return isSharedHosting(alwaysSiteOf(url)) ? "Once" : "Always"
}

/**
 * Domains under which unrelated people's sites live (`shop.myshopify.com`, `films.pages.dev`): Always for
 * one of them holds for its host only, and the domain itself is never kept. `github.io` and `gitlab.io`
 * hosts are kept whole by the country-domain rule already (`.io`), and are listed so that their bare
 * domain is not kept either.
 */
const SHARED_HOSTING: ReadonlySet<string> = new Set([
	"github.io",
	"gitlab.io",
	"pages.dev",
	"workers.dev",
	"vercel.app",
	"netlify.app",
	"web.app",
	"firebaseapp.com",
	"herokuapp.com",
	"blogspot.com",
	"myshopify.com",
	"amazonaws.com",
	"cloudfront.net",
	"azurewebsites.net",
])

/** Shared hosting under every country's domain too: `blogspot.co.uk`, `blogspot.de`. */
const SHARED_IN_EVERY_COUNTRY: ReadonlySet<string> = new Set(["blogspot"])

/** Whether a domain is a whole shared-hosting domain, which no answer may be kept for. */
const isSharedHosting = (domain: string) => {
	if (SHARED_HOSTING.has(domain)) return true
	const [brand = "", ...rest] = domain.split(".")
	const tld = rest.at(-1) ?? ""
	const countryForm =
		tld.length === 2 &&
		(rest.length === 1 || (rest.length === 2 && COUNTRY_SECOND_LEVEL.has(rest[0] ?? "")))
	return countryForm && SHARED_IN_EVERY_COUNTRY.has(brand)
}

/** The labels of the address's host, without `www.`; `undefined` for no web page, an address or a name. */
const domainLabelsOf = (url: string) => {
	const host = webPartsOf(url)?.host.replace(/^www\./, "")
	if (host === undefined) return { host: "", labels: undefined }
	// An address (`127.0.0.1`, `[::1]`) or a single name (`localhost`) is its own site.
	if (/^[\d.]+$|:/.test(host) || !host.includes(".")) return { host, labels: undefined }
	return { host, labels: host.split(".") }
}

/**
 * The site a frame is on, to tell whether a frame's word is its tab's own site's: the registrable domain
 * (`zdf.de` for `player.zdf.de` and `www.zdf.de` alike), widest where `askedSiteOf` is narrow, so a site's
 * player on another of its hosts is taken at its word; but the whole host under shared hosting, where a
 * neighbour's frame is another person's.
 */
export const frameSiteOf = (url: string) => {
	const { host, labels } = domainLabelsOf(url)
	if (labels === undefined) return host
	const tld = labels.at(-1) ?? ""
	const country = labels.length > 2 && tld.length === 2 && COUNTRY_SECOND_LEVEL.has(labels.at(-2) ?? "")
	const registrable = labels.slice(country ? -3 : -2).join(".")
	return isSharedHosting(registrable) ? host : registrable
}

/**
 * The site an address's Widevine question is about, by host: its registrable domain (`films.co.uk` for
 * `player.films.co.uk`), so one answer holds for all of a site's hosts, or its whole host where Bark cannot
 * tell that domain is one site's. That is a host under shared hosting (`SHARED_HOSTING`), and one under a
 * two-letter country domain whose second label is not one countries register under (`sch.uk`, `.de`):
 * with no public suffix list, a narrower key only asks again, where a wider one would move other people's
 * sites. Without `www.`, and empty for an address that is no web page's.
 */
export const askedSiteOf = (url: string) => {
	const { host, labels } = domainLabelsOf(url)
	if (labels === undefined || labels.length <= 2) return host
	const tld = labels.at(-1) ?? ""
	if (tld.length === 2 && !COUNTRY_SECOND_LEVEL.has(labels.at(-2) ?? "")) return host
	return frameSiteOf(url)
}

/**
 * What Always keeps a choice under, and the prompt names: the DRM rule the address falls under, else
 * `askedSiteOf`. Empty for an address that is no web page's.
 */
export const alwaysSiteOf = (url: string) => drmRuleOf(url) ?? askedSiteOf(url)

/** How many sites a profile keeps choices for. */
export const SITE_CHOICES_LIMIT = 500

/**
 * The choices, cut to `SITE_CHOICES_LIMIT`: the oldest kept by Always go first, and choices made by hand
 * only once there are no such left.
 */
const capped = ({ choices, asked }: SiteEngines, newest: string): SiteEngines => {
	const next = new Map(choices)
	const left = new Set(asked)
	for (const oldest of [...left, ...next.keys()]) {
		if (next.size <= SITE_CHOICES_LIMIT) break
		// The choice just made stays, whoever made the others.
		if (oldest === newest) continue
		next.delete(oldest)
		left.delete(oldest)
	}
	return { choices: next, asked: left }
}

/** The choices with the address's site in WebKit, as the person answered Always. */
export const alwaysInWebKit = (engines: SiteEngines, url: string): SiteEngines => {
	const site = alwaysSiteOf(url)
	if (site === "" || isSharedHosting(site)) return engines
	const choices = new Map(engines.choices)
	const asked = new Set(engines.asked)
	// The newest, so the last to go.
	choices.delete(site)
	asked.delete(site)
	choices.set(site, "WebKit")
	asked.add(site)
	return capped({ choices, asked }, site)
}
