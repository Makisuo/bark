import { describe, expect, it } from "vitest"
import { resolveInput } from "./index.ts"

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
	])("opens %s as %s", (input, url) => {
		expect(resolveInput(input)).toBe(url)
	})

	it.each([["effect ui"], ["hello"], ["what is example.com"]])("searches for %s", (input) => {
		expect(resolveInput(input)).toBe(`https://www.google.com/search?q=${encodeURIComponent(input)}`)
	})

	it("opens a blank page for empty input", () => {
		expect(resolveInput("   ")).toBe("about:blank")
	})
})
