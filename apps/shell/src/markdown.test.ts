import { describe, expect, it } from "vitest"
import { markdownLink } from "./markdown.ts"

describe("markdownLink", () => {
	it("links the title to the address", () => {
		expect(markdownLink("Bark", "https://example.com/")).toBe("[Bark](https://example.com/)")
	})

	it("escapes brackets in the title and parentheses in the address", () => {
		expect(markdownLink("[draft] a\\b", "https://en.wikipedia.org/wiki/Arc_(browser)")).toBe(
			"[\\[draft\\] a\\\\b](https://en.wikipedia.org/wiki/Arc_%28browser%29)",
		)
	})

	it("names a page with no title by its address", () => {
		expect(markdownLink("  ", "https://example.com/")).toBe(
			"[https://example.com/](https://example.com/)",
		)
	})
})
