/**
 * Site searches, as Arc's command bar and Chromium's keyword engines have them: a site's own search the
 * palette narrows to when its keyword is typed and Tab pressed, with a pill in the site's colour, so what
 * is typed next searches that site. A keyword whose address takes no words (no `%s`) is a shortcut: typed
 * out in full, Return opens its address. Pure, so it is tested without a browser.
 */
import { Schema } from "effect"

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
 * Arc's own list, in its order, with the colours measured off its pills (Cra's `SiteSearch.all`, from Arc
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

/** An http or https address with a host and no sign-in part (`user@`) that could pass for another site. */
const ADDRESS = /^https?:\/\/([^\s/?#@]+)(?:[/?#]\S*)?$/i

/**
 * Whether `template` can be a site search: an http or https address, with any `%s` after its host. Another
 * scheme (`javascript:`, `data:`, `file:`) would run or open what was typed.
 */
export const isSiteSearchTemplate = (template: string): boolean => {
	const host = ADDRESS.exec(template.trim())?.[1]
	return host !== undefined && !host.includes("%s")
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
 * What Chromium's path escaping keeps (`base::EscapePath`): printable ASCII but for space and
 * `"#%:<>?[\]^\`{|}`, so a slash stays a slash.
 */
const KEPT_IN_PATH = /[!$&'()*+,\-./0-9;=@A-Z_a-z~]/

const encodePath = (words: string) =>
	Array.from(words, (character) =>
		KEPT_IN_PATH.test(character) ? character : encodeURIComponent(character),
	).join("")

/**
 * The address a search for `words` opens. Words that land in the address's path keep their slashes, as in
 * Chromium (`github.com/%s` with `owner/repo` opens the repository); in the query or the fragment they are
 * escaped whole.
 */
export const siteSearchUrl = (search: SiteSearch, words: string): string => {
	const template = search.template.trim()
	const at = template.indexOf("%s")
	if (at === -1) return template
	const before = template.slice(0, at)
	const afterScheme = before.slice(before.indexOf("://") + 3)
	const inPath = afterScheme.includes("/") && !before.includes("?") && !before.includes("#")
	const text = words.trim()
	const encoded = inPath ? encodePath(text) : encodeURIComponent(text)
	// A function, so a `$` the words keep in a path (`$&`, `$'`) is not read as a replacement pattern.
	return template.replaceAll("%s", () => encoded)
}

/**
 * The site search the typed text offers Tab for, as Arc and Chromium offer it, or `null`. One of the
 * user's keywords typed out in full wins, and one of their shortcuts typed out in full offers nothing.
 * Then, when the text completes inline to an address, only the site it completes to, if it is one of
 * Arc's: Tab is kept for taking a completion to any other site, as before (`g` completing to google.com
 * offers no GitHub; `twit` completing to twitch.tv offers no X, where Cra's would). With no completion,
 * the first of Arc's sites whose host the text begins, then, from two letters, a keyword of the user's
 * it begins. Text with a space or a slash is an address or a search, never a keyword.
 */
export const offeredSiteSearch = (
	typed: string,
	completionHost: string | null,
	keywords: ReadonlyArray<SiteSearch>,
	sites: ReadonlyArray<SiteSearch> = ARC_SITE_SEARCHES,
): SiteSearch | null => {
	if (/[\s/]/.test(typed.trim())) return null
	const text = keywordOf(typed)
	if (text === "") return null
	const named = keywords.find((each) => keywordOf(each.keyword) === text)
	if (named !== undefined) return takesWords(named) ? named : null
	if (completionHost !== null) {
		const host = keywordOf(completionHost)
		return sites.find((each) => each.keyword === host && each.keyword.startsWith(text)) ?? null
	}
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
