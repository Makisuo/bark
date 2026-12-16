import { describe, expect, it } from "vitest"
import {
	ARC_SITE_SEARCHES,
	addedSiteSearch,
	chromiumSearchTemplate,
	isSiteSearchTemplate,
	joinedSiteSearches,
	keptSiteSearch,
	MAX_SITE_SEARCHES,
	removedSiteSearch,
	siteSearchesFromChromium,
	keywordShortcut,
	offeredSiteSearch,
	type SiteSearch,
	siteSearchUrl,
	takesWords,
} from "./site-search.ts"

const keyword = (name: string, word: string, template: string): SiteSearch => ({
	name,
	keyword: word,
	template,
	color: null,
})

const repo = keyword("Notes repo", "ghnotes", "https://github.com/example/notes")
const search = keyword("GitHub", "gh", "https://github.com/search?q=%s")
const youtube = ARC_SITE_SEARCHES.find((each) => each.name === "YouTube")

describe("siteSearchUrl", () => {
	// Fable's review of #91: a slash kept in a path made more segments (AC/DC on Spotify, 1/2 Main St on
	// Maps) and `..` went up the site, so words are escaped whole wherever they land.
	it.each([
		["https://open.spotify.com/search/%s", "AC/DC", "https://open.spotify.com/search/AC%2FDC"],
		[
			"https://www.google.com/maps/search/%s",
			"1/2 main st",
			"https://www.google.com/maps/search/1%2F2%20main%20st",
		],
		["https://open.spotify.com/search/%s", "..", "https://open.spotify.com/search/"],
		["https://open.spotify.com/search/%s", "...", "https://open.spotify.com/search/"],
		// In a query, dots are words like any other (Fable's re-check of #91).
		["https://github.com/search?q=%s", "..", "https://github.com/search?q=.."],
		["https://open.spotify.com/search/%s", "a..b", "https://open.spotify.com/search/a..b"],
		["https://github.com/%s", "a b?c#d%e:f", "https://github.com/a%20b%3Fc%23d%25e%3Af"],
		["https://github.com/%s", "æ", "https://github.com/%C3%A6"],
		["https://github.com/search?q=%s", "example/notes", "https://github.com/search?q=example%2Fnotes"],
		["https://docs.example/#%s", "a/b", "https://docs.example/#a%2Fb"],
		[
			"https://www.youtube.com/results?search_query=%s",
			"a&b",
			"https://www.youtube.com/results?search_query=a%26b",
		],
		// A lone surrogate, which cannot be escaped, becomes U+FFFD rather than throwing.
		[
			"https://www.youtube.com/results?search_query=%s",
			"a\uD800",
			"https://www.youtube.com/results?search_query=a%EF%BF%BD",
		],
	])("%s with %s opens %s", (template, words, url) => {
		expect(siteSearchUrl(keyword("Site", "s", template), words)).toBe(url)
	})

	// A `$` in the words is no replacement pattern.
	it.each([
		["https://open.spotify.com/search/%s", "A$$AP", "https://open.spotify.com/search/A%24%24AP"],
		["https://example.com/%s/docs", "a$'b$&", "https://example.com/a%24'b%24%26/docs"],
	])("%s with %s opens %s", (template, words, url) => {
		expect(siteSearchUrl(keyword("Site", "s", template), words)).toBe(url)
	})

	it("opens a shortcut's own address whatever is typed", () => {
		expect(siteSearchUrl(repo, "anything")).toBe("https://github.com/example/notes")
	})
})

describe("offeredSiteSearch", () => {
	it("offers the site whose host the text begins", () => {
		expect(offeredSiteSearch("twit", [])?.keyword).toBe("twitter.com")
		expect(offeredSiteSearch("you", [])).toBe(youtube)
		expect(offeredSiteSearch("www.you", [])).toBe(youtube)
		expect(offeredSiteSearch("gm", [])).toBeNull()
		expect(offeredSiteSearch("d", [])?.name).toBe("Google Drive")
	})

	it("takes a keyword typed out in full over Arc's sites", () => {
		const yt = keyword("YT", "y", "https://yt.example/?q=%s")
		expect(offeredSiteSearch("y", [yt])).toBe(yt)
		expect(offeredSiteSearch("GH", [search])).toBe(search)
	})

	it("offers a keyword the text only begins from two letters, after Arc's sites", () => {
		const docs = keyword("Docs", "zdocs", "https://docs.example/?q=%s")
		expect(offeredSiteSearch("z", [docs])).toBeNull()
		expect(offeredSiteSearch("zd", [docs])).toBe(docs)
	})

	it("offers nothing for text with a space or a slash, or for nothing", () => {
		expect(offeredSiteSearch("you tube", [])).toBeNull()
		expect(offeredSiteSearch("youtube.com/feed", [])).toBeNull()
		expect(offeredSiteSearch("  ", [])).toBeNull()
	})

	// A keyword whose address takes no words takes no Tab.
	it("never offers a shortcut", () => {
		expect(takesWords(repo)).toBe(false)
		expect(offeredSiteSearch("ghnotes", [repo, search])).toBeNull()
		expect(offeredSiteSearch("gh", [repo, search])).toBe(search)
		// Nor does a shortcut typed out in full fall through to one of Arc's sites it begins.
		const corp = keyword("Corp git", "git", "https://git.corp.example/")
		expect(offeredSiteSearch("git", [corp])).toBeNull()
	})
})

describe("keywordShortcut", () => {
	// A keyword with no %s typed out in full opens its address on Return.
	it.each([
		["ghnotes", repo],
		["GHNOTES", repo],
		["www.ghnotes", repo],
		[" ghnotes ", repo],
		["ghcr", null],
		["ghnotes issues", null],
		["gh", null],
		["", null],
	])("%s names %o", (typed, named) => {
		expect(keywordShortcut(typed, [search, repo])).toBe(named)
	})
})

describe("isSiteSearchTemplate", () => {
	it.each([
		["https://github.com/search?q=%s", true],
		["https://github.com/example/notes", true],
		["http://localhost:3000/%s", true],
		["javascript:alert('%s')", false],
		["data:text/html,%s", false],
		["https://%s.example/", false],
		// The words would run on into the host, so `evil.example` typed opens example.comevil.example.
		["https://example.com%s", false],
		["https://%s/x", false],
		["https://example.com:%s/", false],
		["https://user@bank.example/?q=%s", false],
		["github.com/%s", false],
		// An address reads a backslash as a slash, so `https://\/evil.example` opens evil.example.
		["https://\\/%s", false],
		["https://example.com\\%s", false],
		["https://example.com:abc/%s", false],
		["https://example.com:99999/%s", false],
		["https://example.com:8443/?q=%s", true],
		["https://exa%09mple.com/%s", false],
	])("%s is a template: %s", (template, valid) => {
		expect(isSiteSearchTemplate(template)).toBe(valid)
	})
})

describe("the user's keywords", () => {
	const docs = keyword("Docs", "rd", "https://docs.example/?q=%s")

	it("keeps a keyword of one word with a web address, named by its host when unnamed", () => {
		expect(keptSiteSearch(keyword("", " WWW.Rd ", " https://Docs.example/?q=%s "))).toEqual({
			name: "docs.example",
			keyword: "rd",
			template: "https://Docs.example/?q=%s",
			color: null,
		})
		expect(keptSiteSearch({ ...docs, color: "red" })?.color).toBeNull()
		expect(keptSiteSearch({ ...docs, color: "#1DB954" })?.color).toBe("#1DB954")
	})

	it.each([
		["two words", "r d", "https://docs.example/?q=%s"],
		["no keyword", " ", "https://docs.example/?q=%s"],
		["words in the host", "rd", "https://docs.example%s"],
		["a host of words", "rd", "https://%s/x"],
		["another scheme", "rd", "javascript:alert('%s')"],
		["a slash, never offered for Tab", "gh/issues", "https://docs.example/?q=%s"],
		["the % that narrows to tabs", "%", "https://docs.example/?q=%s"],
	])("keeps no keyword with %s", (_, word, template) => {
		expect(keptSiteSearch(keyword("Docs", word, template))).toBeNull()
		expect(addedSiteSearch([docs], keyword("Docs", word, template))).toBeNull()
	})

	it("replaces the search of the same keyword in its place, and removes one by its keyword", () => {
		const other = keyword("Other", "ot", "https://other.example/")
		const changed = keyword("Docs 2", "RD", "https://docs2.example/?q=%s")
		expect(addedSiteSearch([docs, other], changed)?.map(({ name }) => name)).toEqual(["Docs 2", "Other"])
		expect(removedSiteSearch([docs, other], "RD")).toEqual([other])
	})

	it("adds none past the most kept", () => {
		const full = Array.from({ length: MAX_SITE_SEARCHES }, (_, at) =>
			keyword(`S${at}`, `s${at}`, "https://s.example/?q=%s"),
		)
		expect(addedSiteSearch(full, keyword("New", "new", "https://new.example/?q=%s"))).toBeNull()
	})

	it("turns Chromium's keyword addresses into site searches, and leaves what is no web address", () => {
		expect(
			chromiumSearchTemplate(
				"{google:baseURL}search?q={searchTerms}&{google:RLZ}{google:originalQueryForSuggestion}",
			),
		).toBe("https://www.google.com/search?q=%s")
		expect(chromiumSearchTemplate("https://yandex.ru/{yandex:searchPath}?text={searchTerms}")).toBe(
			"https://yandex.ru/search/?text=%s",
		)
		expect(chromiumSearchTemplate("chrome://bookmarks/?q={searchTerms}")).toBeNull()
		expect(chromiumSearchTemplate("https://{searchTerms}.example/")).toBeNull()
		expect(
			siteSearchesFromChromium([
				{ name: "Docs", keyword: "rd", url: "https://docs.example/?q={searchTerms}" },
				{ name: "Docs again", keyword: "RD", url: "https://other.example/?q={searchTerms}" },
				{ name: "History", keyword: "@history", url: "https://history.example/?q={searchTerms}" },
			]),
		).toEqual([docs])
	})

	it("joins imported keywords to the user's, keeping the user's of the same keyword", () => {
		const imported = [
			keyword("Theirs", "rd", "https://theirs.example/?q=%s"),
			keyword("New", "nw", "https://n.example/"),
		]
		expect(joinedSiteSearches([docs], imported).map(({ name }) => name)).toEqual(["Docs", "New"])
	})
})
