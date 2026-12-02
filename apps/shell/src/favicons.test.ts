import { describe, expect, it } from "vitest"
import { makeIcons } from "./favicons.ts"

const png = "data:image/png;base64,iVBORw0KGgo="

describe("makeIcons", () => {
	it("serves a data URL at a short URL, the same one each time", () => {
		const icons = makeIcons()
		const url = icons.url(png)
		expect(url).toMatch(/^bark-icon:\/\/[0-9a-f]{20}$/)
		expect(icons.url(png)).toBe(url)
		expect(icons.source(url)).toBe(png)
	})

	it("finds the icon when the URL comes back with a trailing slash", () => {
		const icons = makeIcons()
		expect(icons.source(`${icons.url(png)}/`)).toBe(png)
	})

	it("leaves other URLs as they are and serves nothing for them", () => {
		const icons = makeIcons()
		expect(icons.url("https://example.com/favicon.ico")).toBe("https://example.com/favicon.ico")
		expect(icons.source("bark-icon://unknown")).toBeUndefined()
	})
})
