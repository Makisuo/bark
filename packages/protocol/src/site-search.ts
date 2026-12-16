/**
 * Site searches, as Arc's command bar and Chromium's keyword engines have them: a site's own search the
 * palette narrows to when its keyword is typed and Tab pressed, with a pill in the site's colour, so what
 * is typed next searches that site. A keyword whose address takes no words (no `%s`) is a shortcut: typed
 * out in full, Return opens its address. Pure, so it is tested without a browser.
 */
import { Schema } from "effect"
import { wellFormed } from "./address.ts"

export const SiteSearch = Schema.Struct({
	/** As the hint and the pill say it: "Search YouTube". */
	name: Schema.String,
	/** What is typed before Tab: a site's host (`youtube.com`) or a short word of the user's own (`yt`). */
	keyword: Schema.String,
	/**
	 * An http or https address with `%s` where the typed words go; without one, an address the keyword is
	 * a shortcut to.
	 */
	template: Schema.String,
	/** The pill's colour as `#RRGGBB`, or `null` for the theme's. */
	color: Schema.NullOr(Schema.String),
})
export type SiteSearch = typeof SiteSearch.Type

const site = (name: string, keyword: string, template: string, color: string): SiteSearch => ({
	name,
	keyword,
	template,
	color,
})

/**
 * Arc's own list, in its order, with the colours measured off its pills (from Arc
 * 1.170). Each is offered once the typed text begins its host.
 */
export const ARC_SITE_SEARCHES: ReadonlyArray<SiteSearch> = [
	site("Google Drive", "drive.google.com", "https://drive.google.com/drive/search?q=%s", "#0F9D58"),
	site("Gmail", "mail.google.com", "https://mail.google.com/mail/u/0/#search/%s", "#D44638"),
	site("Google Maps", "maps.google.com", "https://www.google.com/maps/search/%s", "#FBBC05"),
	site(
		"Google Calendar",
		"calendar.google.com",
		"https://calendar.google.com/calendar/u/0/r/search?q=%s",
		"#9C27B0",
	),
	site("Google Docs", "docs.google.com", "https://docs.google.com/document/u/0/?q=%s", "#4285F4"),
	site("Dropbox", "dropbox.com", "https://www.dropbox.com/search/personal?&query=%s", "#007EE5"),
	site("Amazon", "amazon.com", "https://www.amazon.com/s?k=%s", "#FF9900"),
	site("GitHub", "github.com", "https://github.com/search?q=%s", "#743FC7"),
	site("Figma", "figma.com", "https://www.figma.com/files/search?q=%s", "#F24E1E"),
	site("X", "x.com", "https://x.com/search?q=%s", "#000000"),
	site("X", "twitter.com", "https://x.com/search?q=%s", "#000000"),
	site("YouTube", "youtube.com", "https://www.youtube.com/results?search_query=%s", "#FF0000"),
	site("Wikipedia", "wikipedia.org", "https://wikipedia.org/w/index.php?search=%s", "#FFA500"),
	site("Reddit", "reddit.com", "https://www.reddit.com/search/?q=%s", "#FF4500"),
	site("SoundCloud", "soundcloud.com", "https://soundcloud.com/search?q=%s", "#F85216"),
	site("Asana", "asana.com", "https://app.asana.com/0/search?q=%s", "#F06A6A"),
	site("LinkedIn", "linkedin.com", "https://linkedin.com/search/results/all/?keywords=%s", "#0B66C2"),
	site("Apple Music", "music.apple.com", "https://music.apple.com/us/search?term=%s", "#FA2A44"),
	site("Spotify", "spotify.com", "https://open.spotify.com/search/%s", "#1DB954"),
]

/**
 * An http or https address with a host, and a port of digits if any, and no sign-in part (`user@`) that
 * could pass for another site. A backslash, which an address reads as a slash (`https://\/%s`), is no part
 * of a host, nor is a `%`: neither `%s`, which would let the words choose the host, nor an escape (`%09`).
 */
const ADDRESS = /^https?:\/\/([^\s/?#@\\:[\]%]+|\[[0-9a-f:.]+\])(?::(\d{1,5}))?(?:[/?#]\S*)?$/i

/** The highest port an address can name. */
const MAX_PORT = 65_535

/**
 * Whether `template` can be a site search: an http or https address, with any `%s` after its host, so
 * that whatever is typed opens the same site. Another scheme (`javascript:`, `data:`, `file:`) would run
 * or open what was typed.
 */
export const isSiteSearchTemplate = (template: string): boolean => {
	const [, host, port] = ADDRESS.exec(template.trim()) ?? []
	return host !== undefined && (port === undefined || Number(port) <= MAX_PORT)
}

/** Whether the search takes the typed words: its address has `%s`. One that does not is a shortcut. */
export const takesWords = (search: SiteSearch): boolean => search.template.includes("%s")

/** A keyword as it is compared: lowercased, without spaces at either end or a leading `www.`. */
const keywordOf = (text: string) =>
	text
		.trim()
		.toLowerCase()
		.replace(/^www\./, "")

/**
 * The address a search for `words` opens, the words escaped whole wherever they land: in a path a slash
 * would make more segments (`AC/DC` on Spotify), so it is escaped too. Words of dots alone in a path,
 * which an address reads as `.` and `..` however they are escaped, open the site's search without words;
 * in a query they are searched as typed. A lone surrogate, which cannot be escaped, becomes U+FFFD.
 */
export const siteSearchUrl = (search: SiteSearch, words: string): string => {
	const template = search.template.trim()
	if (!template.includes("%s")) return template
	const text = wellFormed(words.trim())
	const query = template.search(/[?#]/)
	const inPath = query === -1 || template.indexOf("%s") < query
	const encoded = inPath && /^\.+$/.test(text) ? "" : encodeURIComponent(text)
	// A function, so a `$` in the words (`$&`, `$'`) is not read as a replacement pattern.
	return template.replaceAll("%s", () => encoded)
}

/**
 * The site search the typed text offers Tab for, as Arc and Chromium offer it, or `null`. One of the
 * user's keywords typed out in full wins, and one of their shortcuts typed out in full offers nothing.
 * Then the first of Arc's sites whose host the text begins, whatever the text completes to inline, as in
 * Arc (`twit` offers X while it completes to twitch.tv), then, from two letters, a keyword of the
 * user's it begins. Text with a space or a slash is an address or a search, never a keyword.
 */
export const offeredSiteSearch = (
	typed: string,
	keywords: ReadonlyArray<SiteSearch>,
	sites: ReadonlyArray<SiteSearch> = ARC_SITE_SEARCHES,
): SiteSearch | null => {
	if (/[\s/]/.test(typed.trim())) return null
	const text = keywordOf(typed)
	if (text === "") return null
	const named = keywords.find((each) => keywordOf(each.keyword) === text)
	if (named !== undefined) return takesWords(named) ? named : null
	const started = sites.find((each) => each.keyword.startsWith(text))
	if (started !== undefined) return started
	if (text.length < 2) return null
	return keywords.find((each) => takesWords(each) && keywordOf(each.keyword).startsWith(text)) ?? null
}

/**
 * The shortcut the typed text names: a keyword of the user's whose address takes no words, typed out in
 * full and alone, so Return opens its address (Chromium's "shorthand for a URL"). Case and a leading
 * `www.` don't count; words after it make it no shortcut, and they are searched as usual.
 */
export const keywordShortcut = (typed: string, keywords: ReadonlyArray<SiteSearch>): SiteSearch | null => {
	const text = keywordOf(typed)
	if (text === "" || /\s/.test(text)) return null
	return keywords.find((each) => !takesWords(each) && keywordOf(each.keyword) === text) ?? null
}

/** How many site searches and shortcuts the user keeps; past it, adding one does nothing. */
export const MAX_SITE_SEARCHES = 500

/**
 * The site search as it is kept, or `null` for one that cannot be: a keyword of one word, without `www.`,
 * a slash or a `%`;
 * an http or https address with any `%s` after its host (`isSiteSearchTemplate`); its name, or its
 * address's host without one. Its colour, `#RRGGBB` or none.
 */
export const keptSiteSearch = (search: SiteSearch): SiteSearch | null => {
	const keyword = keywordOf(search.keyword)
	const template = search.template.trim()
	// A keyword with a slash, or the `%` that narrows to tabs, could never be offered for Tab.
	if (keyword === "" || /[\s/%]/.test(keyword) || !isSiteSearchTemplate(template)) return null
	const host = ADDRESS.exec(template)?.[1]?.toLowerCase() ?? keyword
	const color = search.color !== null && /^#[0-9a-f]{6}$/i.test(search.color) ? search.color : null
	return { name: search.name.trim() === "" ? host : search.name.trim(), keyword, template, color }
}

/**
 * The user's site searches with `search` kept in them, taking the place of one of its keyword, or `null`
 * when it cannot be kept or there is no room.
 */
export const addedSiteSearch = (
	searches: ReadonlyArray<SiteSearch>,
	search: SiteSearch,
): ReadonlyArray<SiteSearch> | null => {
	const kept = keptSiteSearch(search)
	if (kept === null) return null
	const at = searches.findIndex((each) => keywordOf(each.keyword) === kept.keyword)
	if (at !== -1) return searches.with(at, kept)
	return searches.length >= MAX_SITE_SEARCHES ? null : [...searches, kept]
}

/** The user's site searches without the one of `keyword`. */
export const removedSiteSearch = (
	searches: ReadonlyArray<SiteSearch>,
	keyword: string,
): ReadonlyArray<SiteSearch> => searches.filter((each) => keywordOf(each.keyword) !== keywordOf(keyword))

/**
 * A Chromium keyword engine's address (`keywords.url` in its `Web Data`) as a site search's, or `null`
 * for one that is no web address (after artile's `normalizeChromiumSearchTemplate`, PR #57).
 * `{searchTerms}` becomes `%s`, Google's base address Google's, and other `{…}` parameters go.
 */
export const chromiumSearchTemplate = (raw: string): string | null => {
	const template = raw
		.trim()
		.replaceAll("{google:baseURL}", "https://www.google.com/")
		.replaceAll("{searchTerms}", "%s")
		.replaceAll("{yandex:searchPath}", "search/")
		.replace(/\{[a-zA-Z0-9_:-]+\}/g, "")
		.replace(/([?&])&+/g, "$1")
		.replace(/[?&]ie=$/i, "")
		.replace(/[?&]+$/, "")
	return isSiteSearchTemplate(template) && !template.includes("\\") ? template : null
}

/** A row of a Chromium profile's `keywords` table. */
export interface ChromiumKeyword {
	readonly name: string
	readonly keyword: string
	readonly url: string
}

/**
 * Chromium's keyword engines as site searches, the first of each keyword: those whose keyword is a word
 * and whose address is a web address. Its `@` scopes (`@tabs`, `@history`) are the palette's own.
 */
export const siteSearchesFromChromium = (rows: ReadonlyArray<ChromiumKeyword>): Array<SiteSearch> => {
	const seen = new Set<string>()
	return rows.flatMap((row) => {
		const template = chromiumSearchTemplate(row.url)
		if (template === null || row.keyword.trim().startsWith("@")) return []
		const kept = keptSiteSearch({ name: row.name, keyword: row.keyword, template, color: null })
		if (kept === null || seen.has(kept.keyword)) return []
		seen.add(kept.keyword)
		return [kept]
	})
}

/** The user's site searches with those imported whose keyword they have no search for yet. */
export const joinedSiteSearches = (
	searches: ReadonlyArray<SiteSearch>,
	imported: ReadonlyArray<SiteSearch>,
): ReadonlyArray<SiteSearch> => {
	const known = new Set(searches.map((each) => keywordOf(each.keyword)))
	const added = imported.filter((each) => !known.has(keywordOf(each.keyword)))
	return [...searches, ...added].slice(0, Math.max(searches.length, MAX_SITE_SEARCHES))
}
