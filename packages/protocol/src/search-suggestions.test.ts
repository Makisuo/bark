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
		["x".repeat(201), false],
	])("%s is sent: %s", (text, sent) => {
		expect(asksSuggestionsFor(text, google, [mail])).toBe(sent)
	})
})
