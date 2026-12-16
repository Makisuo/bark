import { describe, expect, it } from "vitest"
import {
	ARC_SITE_SEARCHES,
	isSiteSearchTemplate,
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

const repo = keyword("Cra repo", "ghcra", "https://github.com/VictorKildahl/cra")
const search = keyword("GitHub", "gh", "https://github.com/search?q=%s")
const youtube = ARC_SITE_SEARCHES.find((each) => each.name === "YouTube")

describe("siteSearchUrl", () => {
	// Cra #1777: Chromium escapes words in the path as a path, so a slash stays a slash.
	it.each([
		["https://github.com/%s", "VictorKildahl/cra", "https://github.com/VictorKildahl/cra"],
		["https://github.com/%s", "a b?c#d%e:f", "https://github.com/a%20b%3Fc%23d%25e%3Af"],
		["https://github.com/%s", "æ", "https://github.com/%C3%A6"],
		[
			"https://github.com/search?q=%s",
			"VictorKildahl/cra",
			"https://github.com/search?q=VictorKildahl%2Fcra",
		],
		["https://docs.example/#%s", "a/b", "https://docs.example/#a%2Fb"],
		[
			"https://www.youtube.com/results?search_query=%s",
			"a&b",
			"https://www.youtube.com/results?search_query=a%26b",
		],
	])("%s with %s opens %s", (template, words, url) => {
		expect(siteSearchUrl(keyword("Site", "s", template), words)).toBe(url)
	})

	// The words go in as they are: a `$` they keep in a path is no replacement pattern.
	it.each([
		["https://open.spotify.com/search/%s", "A$$AP", "https://open.spotify.com/search/A$$AP"],
		["https://example.com/%s/docs", "a$'b$&", "https://example.com/a$'b$&/docs"],
	])("%s with %s opens %s", (template, words, url) => {
		expect(siteSearchUrl(keyword("Site", "s", template), words)).toBe(url)
	})

	it("opens a shortcut's own address whatever is typed", () => {
		expect(siteSearchUrl(repo, "anything")).toBe("https://github.com/VictorKildahl/cra")
	})
})

describe("offeredSiteSearch", () => {
	it("offers the site whose host the text begins", () => {
		expect(offeredSiteSearch("twit", null, [])?.keyword).toBe("twitter.com")
		expect(offeredSiteSearch("you", null, [])).toBe(youtube)
		expect(offeredSiteSearch("www.you", null, [])).toBe(youtube)
		expect(offeredSiteSearch("gm", null, [])).toBeNull()
		expect(offeredSiteSearch("d", null, [])?.name).toBe("Google Drive")
	})

	// Bark keeps Tab for an inline completion to another site; Cra's offers X for "twit" completing to twitch.tv.
	it("offers only the site the text completes to, so Tab still takes a completion to another", () => {
		expect(offeredSiteSearch("x", "x.com", [])?.keyword).toBe("x.com")
		expect(offeredSiteSearch("d", "dropbox.com", [])?.name).toBe("Dropbox")
		expect(offeredSiteSearch("you", "www.youtube.com", [])).toBe(youtube)
		expect(offeredSiteSearch("twit", "twitch.tv", [])).toBeNull()
		expect(offeredSiteSearch("g", "google.com", [])).toBeNull()
	})

	it("takes a keyword typed out in full over Arc's sites", () => {
		const yt = keyword("YT", "y", "https://yt.example/?q=%s")
		expect(offeredSiteSearch("y", null, [yt])).toBe(yt)
		expect(offeredSiteSearch("GH", null, [search])).toBe(search)
	})

	it("offers a keyword the text only begins from two letters, after Arc's sites", () => {
		const docs = keyword("Docs", "zdocs", "https://docs.example/?q=%s")
		expect(offeredSiteSearch("z", null, [docs])).toBeNull()
		expect(offeredSiteSearch("zd", null, [docs])).toBe(docs)
	})

	it("offers nothing for text with a space or a slash, or for nothing", () => {
		expect(offeredSiteSearch("you tube", null, [])).toBeNull()
		expect(offeredSiteSearch("youtube.com/feed", null, [])).toBeNull()
		expect(offeredSiteSearch("  ", null, [])).toBeNull()
	})

	// Cra #1785: a keyword whose address takes no words takes no Tab.
	it("never offers a shortcut", () => {
		expect(takesWords(repo)).toBe(false)
		expect(offeredSiteSearch("ghcra", null, [repo, search])).toBeNull()
		expect(offeredSiteSearch("gh", null, [repo, search])).toBe(search)
		// Nor does a shortcut typed out in full fall through to one of Arc's sites it begins.
		const corp = keyword("Corp git", "git", "https://git.corp.example/")
		expect(offeredSiteSearch("git", null, [corp])).toBeNull()
	})
})

describe("keywordShortcut", () => {
	// Cra #1785: a keyword with no %s typed out in full opens its address on Return.
	it.each([
		["ghcra", repo],
		["GHCRA", repo],
		["www.ghcra", repo],
		[" ghcra ", repo],
		["ghcr", null],
		["ghcra issues", null],
		["gh", null],
		["", null],
	])("%s names %o", (typed, named) => {
		expect(keywordShortcut(typed, [search, repo])).toBe(named)
	})
})

describe("isSiteSearchTemplate", () => {
	it.each([
		["https://github.com/search?q=%s", true],
		["https://github.com/VictorKildahl/cra", true],
		["http://localhost:3000/%s", true],
		["javascript:alert('%s')", false],
		["data:text/html,%s", false],
		["https://%s.example/", false],
		["https://user@bank.example/?q=%s", false],
		["github.com/%s", false],
	])("%s is a template: %s", (template, valid) => {
		expect(isSiteSearchTemplate(template)).toBe(valid)
	})
})
