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

	it("lets the least recently shown icons go past the limit, but never one the last state showed", () => {
		const icons = makeIcons({ icons: 2, chars: Infinity })
		const a = "data:image/png;base64,a"
		const b = "data:image/png;base64,b"
		const c = "data:image/png;base64,c"
		const urls = [icons.url(a), icons.url(b), icons.url(c)] as const
		// All three in the state just sent: none goes, though there is room for two.
		icons.settle()
		expect(urls.map((url) => icons.source(url))).toEqual([a, b, c])
		// The next state shows only `c` and `a`: `b`, the least recently shown, goes.
		icons.url(c)
		icons.url(a)
		icons.settle()
		expect(urls.map((url) => icons.source(url))).toEqual([a, undefined, c])
		// Seen again, it comes back at the same URL.
		expect(icons.url(b)).toBe(urls[1])
		expect(icons.source(urls[1])).toBe(b)
	})

	it("lets icons go past the size limit too", () => {
		const big = `data:image/png;base64,${"A".repeat(100)}`
		const icons = makeIcons({ icons: Infinity, chars: big.length })
		const first = icons.url(big)
		icons.settle()
		icons.url(png)
		icons.settle()
		expect(icons.source(first)).toBeUndefined()
		expect(icons.source(icons.url(png))).toBe(png)
	})
})
