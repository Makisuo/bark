import { describe, expect, it } from "vitest"
import {
	DEFAULT_SEARCH_ENGINE,
	isSearchTemplate,
	resolveInput,
	resolvesToAddress,
	SEARCH_ENGINES,
	SearchEngine,
	searchEngineLabel,
	searchUrl,
} from "./index.ts"

const google = DEFAULT_SEARCH_ENGINE
const googled = (text: string) => `https://www.google.com/search?q=${encodeURIComponent(text)}`

describe("resolveInput", () => {
	it.each([
		["https://example.com/a?b=c", "https://example.com/a?b=c"],
		["example.com", "https://example.com"],
		["news.ycombinator.com/item?id=1", "https://news.ycombinator.com/item?id=1"],
		["localhost:5173", "http://localhost:5173"],
		["192.168.1.10:8080/x", "http://192.168.1.10:8080/x"],
		["chrome-extension://abc/popup.html", "chrome-extension://abc/popup.html"],
		["about:blank", "about:blank"],
		["  example.com  ", "https://example.com"],
		["data:image/png;base64,iVBORw0KGgo=", "data:image/png;base64,iVBORw0KGgo="],
		["data:,hello", "data:,hello"],
		["data:text/plain;charset=utf-8,hi", "data:text/plain;charset=utf-8,hi"],
		["data:application/pdf;base64,JVBERi0=", "data:application/pdf;base64,JVBERi0="],
	])("opens %s as %s", (input, url) => {
		expect(resolveInput(input, google)).toBe(url)
	})

	it.each([["effect ui"], ["hello"], ["what is example.com"]])("searches for %s", (input) => {
		expect(resolveInput(input, google)).toBe(googled(input))
	})

	it("opens a blank page for empty input", () => {
		expect(resolveInput("   ", google)).toBe("about:blank")
	})

	it.each([
		["javascript:alert(document.cookie)"],
		["JavaScript:alert(1)"],
		["javascript://example.com/%0Aalert(1)"],
		["java\nscript:alert(1)"],
		["\tjavascript:alert(1)"],
		["\u0001javascript:alert(1)"],
		["vbscript:msgbox(1)"],
	])("searches for script typed or pasted as an address: %j", (input) => {
		expect(resolveInput(input, google)).toBe(googled(input.trim()))
	})

	it.each([
		["data:text/html,<h1>Sign in to your bank</h1>"],
		["data:text/html;base64,PGgxPkhpPC9oMT4="],
		["DATA:TEXT/HTML,<script>alert(1)</script>"],
		["data:application/xhtml+xml,<html/>"],
		["data:image/svg+xml,<svg onload=alert(1)>"],
		["data:text/xml,<a/>"],
	])("searches for a page written into a data: URL: %s", (input) => {
		expect(resolveInput(input, google)).toBe(googled(input))
	})

	it("searches with the engine chosen", () => {
		expect(resolveInput("effect ui", SearchEngine.cases.DuckDuckGo.make({}))).toBe(
			"https://duckduckgo.com/?q=effect%20ui",
		)
	})
})

describe("searchUrl", () => {
	it.each(SEARCH_ENGINES.map(({ name, template }) => [name, template] as const))(
		"puts the query into %s's template",
		(name, template) => {
			const engine = SearchEngine.make({ _tag: name } as SearchEngine)
			expect(searchUrl(engine, " a&b c ")).toBe(template.replace("%s", "a%26b%20c"))
		},
	)

	it("fills every %s of a custom template", () => {
		const engine = SearchEngine.cases.Custom.make({ template: "https://example.com/s?q=%s&echo=%s" })
		expect(searchUrl(engine, "x y")).toBe("https://example.com/s?q=x%20y&echo=x%20y")
	})

	// Fable's review of #91: a lone surrogate, pasted or cut in half, threw from encodeURIComponent.
	it("searches text with a lone surrogate, as U+FFFD", () => {
		expect(searchUrl(SearchEngine.cases.Google.make({}), "a\uD800")).toBe(googled("a\uFFFD"))
	})

	it("searches Google with a custom template that cannot search", () => {
		const engine = SearchEngine.cases.Custom.make({ template: "javascript:alert('%s')" })
		expect(searchUrl(engine, "x")).toBe(googled("x"))
		expect(searchEngineLabel(engine)).toBe("Google")
	})
})

describe("isSearchTemplate", () => {
	it.each([
		["https://example.com/search?q=%s", true],
		["http://localhost:8080/?q=%s", true],
		["  https://kagi.com/search?q=%s  ", true],
		["https://example.com/search", false],
		["javascript:alert('%s')", false],
		["data:text/html,%s", false],
		["file:///tmp/%s", false],
		["https://%s.example.com/", false],
		["https://google.com@evil.example/?q=%s", false],
		["https://example.com/ q=%s", false],
	])("says whether %s can search: %s", (template, valid) => {
		expect(isSearchTemplate(template)).toBe(valid)
	})
})

describe("searchEngineLabel", () => {
	it("names a preset as people know it, and a custom search by its host", () => {
		expect(searchEngineLabel(SearchEngine.cases.Brave.make({}))).toBe("Brave Search")
		expect(
			searchEngineLabel(
				SearchEngine.cases.Custom.make({ template: "https://Search.Example.org/?q=%s" }),
			),
		).toBe("search.example.org")
	})
})

describe("resolvesToAddress", () => {
	it("tells an address typed from a search, even one that names a site", () => {
		expect(resolvesToAddress("linear.app", google)).toBe(true)
		expect(resolvesToAddress("https://linear.app/pricing", google)).toBe(true)
		expect(resolvesToAddress("linear.app pricing", google)).toBe(false)
		expect(resolvesToAddress("what is linear", google)).toBe(false)
	})
})
