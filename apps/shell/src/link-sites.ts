/**
 * What Bark decides about a link from its URL alone: whether another app may hand it over, and which
 * site it is on, for Peek (`browser.ts`).
 */
/** Whether `url` is a web page another app may hand Bark: http or https only. */
export const isWebLink = (url: string) => {
	if (!URL.canParse(url)) return false
	const { protocol } = new URL(url)
	return protocol === "http:" || protocol === "https:"
}

/**
 * Schemes a page may not open a tab on. A page's own navigation to these is refused by Chromium, but a
 * tab the browser opens for a page's `window.open` or `target=_blank` link is loaded by the browser, which
 * is let go anywhere: a file on disk, a script, the browser's own pages.
 */
const NOT_FROM_PAGES: ReadonlySet<string> = new Set([
	"file:",
	"javascript:",
	"data:",
	"view-source:",
	"chrome:",
	"devtools:",
])

/**
 * Whether a page may open `url` in a new tab: the web, a blob it made, a blank page (`window.open()`), or
 * a link for another app (which asks first, `permissions.ts`); not a file, a script or the browser's own
 * pages.
 */
export const opensFromPage = (url: string) =>
	url === "" || (URL.canParse(url) && !NOT_FROM_PAGES.has(new URL(url).protocol))

/** The web links among a command line's arguments: those after the app's own path and flags. */
export const linksIn = (argv: ReadonlyArray<string>): Array<string> =>
	argv.filter((each) => !each.startsWith("-") && isWebLink(each))

/** The labels countries put under their own domain for others to register under (`co.uk`, `com.au`). */
export const COUNTRY_SECOND_LEVEL: ReadonlySet<string> = new Set([
	"co",
	"com",
	"net",
	"org",
	"gov",
	"edu",
	"ac",
	"ne",
	"or",
	"go",
])

/**
 * The site a URL is on, roughly its registrable domain: the last two labels of its host, or three under
 * a country's second-level domain (`bbc.co.uk`, `example.com.au`). There is no public suffix list here:
 * a site under a rarer suffix counts as wider than it is, so a link between two such sites does not peek.
 */
export const siteOf = (url: string): string | null => {
	if (!URL.canParse(url)) return null
	const { hostname, protocol } = new URL(url)
	if (protocol !== "http:" && protocol !== "https:") return null
	if (/^[\d.]+$/.test(hostname) || hostname.startsWith("[")) return hostname
	const labels = hostname.split(".")
	const tld = labels.at(-1) ?? ""
	const second = labels.at(-2) ?? ""
	const countrySecondLevel = tld.length === 2 && labels.length > 2 && COUNTRY_SECOND_LEVEL.has(second)
	return labels.slice(countrySecondLevel ? -3 : -2).join(".")
}

/** Whether a link from `from` to `to` stays on the same site, so it opens as it would anywhere else. */
export const sameSite = (from: string, to: string) => {
	const site = siteOf(to)
	return site === null || site === siteOf(from)
}
