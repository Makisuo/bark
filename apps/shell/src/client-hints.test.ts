import { describe, expect, it } from "vitest"
import { secChUa, withClientHints } from "./client-hints.ts"

describe("secChUa", () => {
	it("matches the brand list Chromium sends for each major version", () => {
		// Bark's Electron 45 (Chromium 156), read from a page's own fetch.
		expect(secChUa(156)).toBe(`"Not:A-Brand";v="8", "Chromium";v="156"`)
		expect(secChUa(120)).toBe(`"Not_A Brand";v="8", "Chromium";v="120"`)
		expect(secChUa(125)).toBe(`"Chromium";v="125", "Not.A/Brand";v="24"`)
	})
})

describe("withClientHints", () => {
	it("adds the low-entropy hints to a secure navigation", () => {
		expect(withClientHints("https://example.com/", { Accept: "*/*" }, 156, "darwin")).toEqual({
			Accept: "*/*",
			"sec-ch-ua": `"Not:A-Brand";v="8", "Chromium";v="156"`,
			"sec-ch-ua-mobile": "?0",
			"sec-ch-ua-platform": `"macOS"`,
		})
		expect(withClientHints("http://localhost:3000/", {}, 156, "win32")["sec-ch-ua-platform"]).toBe(
			`"Windows"`,
		)
	})

	it("leaves insecure requests and hints already sent alone", () => {
		expect(withClientHints("http://example.com/", {}, 156, "linux")).toEqual({})
		const sent = { "Sec-CH-UA": `"Brave";v="1"` }
		expect(withClientHints("https://example.com/", sent, 156, "linux")).toBe(sent)
	})
})
