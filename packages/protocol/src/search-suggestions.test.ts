import { describe, expect, it } from "vitest"
import { SearchEngine } from "./address.ts"
import {
	asksSuggestionsFor,
	suggestionsFrom,
	suggestionsUrl,
	suggestsSearches,
} from "./search-suggestions.ts"

describe("suggestionsUrl", () => {
	it.each([
		["Google", "https://suggestqueries.google.com/complete/search?client=firefox&q=tea%20%26%20coffee"],
		["DuckDuckGo", "https://duckduckgo.com/ac/?type=list&q=tea%20%26%20coffee"],
		["Bing", "https://api.bing.com/osjson.aspx?query=tea%20%26%20coffee"],
		["Brave", "https://search.brave.com/api/suggest?q=tea%20%26%20coffee"],
		["Ecosia", "https://ac.ecosia.org/autocomplete?type=list&q=tea%20%26%20coffee"],
	] as const)("asks %s for the words escaped whole", (name, url) => {
		expect(suggestionsUrl(SearchEngine.make({ _tag: name }), " tea & coffee ")).toBe(url)
	})

	it("asks no engine without a suggestion address, nor for nothing or a text past its length", () => {
		expect(suggestsSearches(SearchEngine.make({ _tag: "Kagi" }))).toBe(false)
		expect(suggestsSearches(SearchEngine.make({ _tag: "Perplexity" }))).toBe(false)
		expect(
			suggestsSearches(SearchEngine.cases.Custom.make({ template: "https://search.example/?q=%s" })),
		).toBe(false)
		const google = SearchEngine.make({ _tag: "Google" })
		expect(suggestionsUrl(google, "  ")).toBeNull()
		expect(suggestionsUrl(google, "a".repeat(201))).toBeNull()
		expect(suggestionsUrl(google, "\uD800")).toContain("q=%EF%BF%BD")
	})
})

describe("suggestionsFrom", () => {
	it("takes the first five searches, once each, without the typed text", () => {
		const answer = [
			"tea",
			["tea", "Tea pot", "tea pot", "", "green tea", 4, "tea time", "iced tea", "chai", "matcha"],
		]
		expect(suggestionsFrom(answer, "Tea")).toEqual([
			"Tea pot",
			"green tea",
			"tea time",
			"iced tea",
			"chai",
		])
	})

	it.each([
		["no answer", null],
		["a record", { suggestions: ["tea"] }],
		["no list", ["tea"]],
		["a list of another kind", ["tea", "tea pot"]],
		["only a suggestion past 200 characters", ["tea", [`tea ${"x".repeat(200)}`]]],
	])("reads %s as none", (_, answer) => {
		expect(suggestionsFrom(answer, "tea")).toEqual([])
	})
})

describe("asksSuggestionsFor", () => {
	const google = SearchEngine.make({ _tag: "Google" })
	const mail = { name: "Mail", keyword: "mail", template: "https://mail.example/", color: null }

	it.each([
		["green tea", true],
		["note: buy tea", true],
		["  ", false],
		["https://intranet.example/doc?token=secret", false],
		["http://localhost:3000/admin", false],
		["localhost:3000", false],
		["192.168.1.1/login", false],
		["example.com/private", false],
		["javascript:alert(1)", false],
		["data:text/html,<b>hi</b>", false],
		["mail", false],
		["x".repeat(101), false],
		// Keys, tokens, card numbers and emails.
		["ghp_16C7e42F292c6912E7710c838347Ae178B4a", false],
		["sk-ant-api03-abcdefghijklmnop", false],
		["4111 1111 1111 1111", false],
		["4111-1111-1111-1111", false],
		["bob@example.com", false],
		["Zm9vYmFyYmF6cXV4cXV1eGNvcmdl", false],
		["9f86d081884c7d659a2feaa0c55ad015", false],
		// Places in other forms than an address Return opens.
		["x.com?token=secret", false],
		["intranet/page?token=abc", false],
		["wiki/Secret_Project", false],
		["example.com/a b?token=abc", false],
		["//example.com/doc", false],
		["https//example.com/doc", false],
		["[::1]:3000", false],
		["intranet:8080", false],
		["~/secret", false],
		["/etc/passwd", false],
		["\\\\fileserver\\share", false],
		["java\tscript:alert(1)", false],
		// Unbracketed IPv6, escaped addresses and paths, and what NFKC makes of fullwidth forms.
		["2001:db8::1", false],
		["::1", false],
		["http%3A%2F%2Fintranet%2Fdoc", false],
		["localhost%3A3000", false],
		["%2Fetc%2Fpasswd", false],
		["\uFF4C\uFF4F\uFF43\uFF41\uFF4C\uFF48\uFF4F\uFF53\uFF54:3000", false],
		["bob\uFF20example.com", false],
		["\uFF14\uFF11\uFF11\uFF11 1111 1111 1111", false],
		["4111\u00A01111\u00A01111\u00A01111", false],
		// Characters unseen as they are typed.
		["green\u200Btea", false],
		["green \u202Eaet", false],
		// More keys, and secrets given by name.
		["sk-abc", false],
		["sk_live_abc", false],
		["pk_test_abc", false],
		["rk_abc", false],
		["password=hunter2", false],
		["api key=abc", false],
		["token=abc", false],
		// A pending ask must not outlive these: their first keys may go, the rest may not.
		["4111 1111 111", true],
		["intranet", true],
		["intranet/payroll", false],
		// Searches that only look a little like those still go.
		["24/7 pharmacy", true],
		["a/b testing", true],
		["tcp/ip model", true],
		["what is c# for?", true],
		["meeting at 10:30", true],
		["supercalifragilisticexpialidocious", true],
		["iphone 15 pro", true],
	])("%s is sent: %s", (text, sent) => {
		expect(asksSuggestionsFor(text, google, [mail])).toBe(sent)
	})
})
