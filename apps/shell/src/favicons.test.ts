import { describe, expect, it } from "vitest"
import { makeIcons } from "./favicons.ts"

const png = "data:image/png;base64,iVBORw0KGgo="

describe("makeIcons", () => {
	it("serves a data URL at a short URL, the same one each time", () => {
		const icons = makeIcons()
		const url = icons.url(png)
		expect(url).toMatch(/^bark-icon:\/\/[0-9a-f]{20}$/)
		expect(icons.url(png)).toBe(url)
		expect(icons.source(url)).toEqual({ src: png, owner: undefined })
	})

	it("finds the icon when the URL comes back with a trailing slash", () => {
		const icons = makeIcons()
		expect(icons.source(`${icons.url(png)}/`)?.src).toBe(png)
	})

	it("leaves a web URL with no owner, and other URLs, as they are and serves nothing for them", () => {
		const icons = makeIcons()
		expect(icons.url("https://example.com/favicon.ico")).toBe("https://example.com/favicon.ico")
		expect(icons.url("chrome://favicon")).toBe("chrome://favicon")
		expect(icons.source("bark-icon://unknown")).toBeUndefined()
	})

	it("serves a web icon for its owner, so it is fetched in the owner's session", () => {
		const icons = makeIcons<string>()
		const src = "https://intranet.example.com/favicon.ico"
		const work = icons.url(src, { key: "persist:work", value: "work" })
		expect(work).toMatch(/^bark-icon:\/\/[0-9a-f]{20}$/)
		expect(icons.source(work)).toEqual({ src, owner: "work" })
		// Another profile's tab with the same icon fetches it with its own cookies, at its own URL.
		const home = icons.url(src, { key: "persist:home", value: "home" })
		expect(home).not.toBe(work)
		expect(icons.source(home)).toEqual({ src, owner: "home" })
		// A `data:` icon needs no owner, and the same one is one URL for every profile.
		expect(icons.url(png, { key: "persist:work", value: "work" })).toBe(icons.url(png))
		expect(icons.source(icons.url(png, { key: "persist:work", value: "work" }))?.owner).toBeUndefined()
	})

	it("lets the least recently shown icons go past the limit, but never one the last state showed", () => {
		const icons = makeIcons({ icons: 2, chars: Infinity })
		const a = "data:image/png;base64,a"
		const b = "data:image/png;base64,b"
		const c = "data:image/png;base64,c"
		const urls = [icons.url(a), icons.url(b), icons.url(c)] as const
		// All three in the state just sent: none goes, though there is room for two.
		icons.settle()
		expect(urls.map((url) => icons.source(url)?.src)).toEqual([a, b, c])
		// The next state shows only `c` and `a`: `b`, the least recently shown, goes.
		icons.url(c)
		icons.url(a)
		icons.settle()
		expect(urls.map((url) => icons.source(url)?.src)).toEqual([a, undefined, c])
		// Seen again, it comes back at the same URL.
		expect(icons.url(b)).toBe(urls[1])
		expect(icons.source(urls[1])?.src).toBe(b)
	})

	it("lets icons go past the size limit too", () => {
		const big = `data:image/png;base64,${"A".repeat(100)}`
		const icons = makeIcons({ icons: Infinity, chars: big.length })
		const first = icons.url(big)
		icons.settle()
		icons.url(png)
		icons.settle()
		expect(icons.source(first)).toBeUndefined()
		expect(icons.source(icons.url(png))?.src).toBe(png)
	})
})
