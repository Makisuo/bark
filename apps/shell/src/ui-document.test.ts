import { describe, expect, it } from "vitest"
import { makeIsUiDocument } from "./ui-document.ts"

describe("makeIsUiDocument", () => {
	const built = makeIsUiDocument(undefined, "/Applications/Bark.app/Contents/Resources/ui/dist/index.html")

	it("takes the built UI, whichever of its pages the query names", () => {
		expect(built("file:///Applications/Bark.app/Contents/Resources/ui/dist/index.html")).toBe(true)
		expect(
			built("file:///Applications/Bark.app/Contents/Resources/ui/dist/index.html?page=overlay"),
		).toBe(true)
	})

	it("refuses any other page: a site, another file, a dropped one", () => {
		expect(built("https://example.com/")).toBe(false)
		expect(built("file:///Users/ada/Downloads/evil.html")).toBe(false)
		expect(built("javascript:alert(1)")).toBe(false)
		expect(built("not a url")).toBe(false)
	})

	it("takes any page of the dev server while the UI is worked on, and nothing else", () => {
		const dev = makeIsUiDocument("http://localhost:5199", "/x/index.html")
		expect(dev("http://localhost:5199/?page=overlay")).toBe(true)
		expect(dev("http://localhost:5200/")).toBe(false)
		expect(dev("file:///x/index.html")).toBe(false)
	})
})
