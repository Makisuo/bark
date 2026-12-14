import { describe, expect, it } from "vitest"
import { clientHintsExtension, clientHintsRule, secChUa, withClientHints } from "./client-hints.ts"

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

	it("does not add desktop Chrome hints to non-Chrome mobile emulation user agents", () => {
		const safari = {
			"User-Agent":
				"Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
		}
		expect(withClientHints("https://example.com/", safari, 156, "darwin")).toBe(safari)
		const androidChrome = withClientHints(
			"https://example.com/",
			{
				"User-Agent":
					"Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36",
			},
			156,
			"darwin",
		)
		expect(androidChrome["sec-ch-ua-mobile"]).toBe("?1")
		expect(androidChrome["sec-ch-ua-platform"]).toBe(`"Android"`)
	})
})

describe("clientHintsRule", () => {
	it("sets the hints withClientHints adds to a desktop Chrome navigation", () => {
		const rule = clientHintsRule(156, "darwin")
		expect(
			Object.fromEntries(rule.action.requestHeaders.map(({ header, value }) => [header, value])),
		).toEqual(withClientHints("https://example.com/", {}, 156, "darwin"))
		expect(rule.action.requestHeaders).toEqual([
			{ header: "sec-ch-ua", operation: "set", value: `"Not:A-Brand";v="8", "Chromium";v="156"` },
			{ header: "sec-ch-ua-mobile", operation: "set", value: "?0" },
			{ header: "sec-ch-ua-platform", operation: "set", value: `"macOS"` },
		])
		expect(clientHintsRule(156, "win32").action.requestHeaders[2]?.value).toBe(`"Windows"`)
		expect(clientHintsRule(156, "linux").action.requestHeaders[2]?.value).toBe(`"Linux"`)
		expect(rule.condition.resourceTypes).toEqual(["main_frame", "sub_frame"])
	})

	it("matches the origins Chromium sends hints to, and no others", () => {
		const matches = (url: string) =>
			new RegExp(clientHintsRule(156, "linux").condition.regexFilter).test(url)
		expect(matches("https://example.com/")).toBe(true)
		expect(matches("http://localhost:3000/app")).toBe(true)
		expect(matches("http://127.0.0.1/")).toBe(true)
		expect(matches("http://[::1]:8080/")).toBe(true)
		expect(matches("http://example.com/")).toBe(false)
		expect(matches("http://localhost.example.com/")).toBe(false)
		expect(matches("http://127.0.0.1.example.com/")).toBe(false)
	})
})

describe("clientHintsExtension", () => {
	it("is a worker that keeps the rule as a dynamic one", () => {
		const files = clientHintsExtension(156, "win32")
		const manifest: unknown = JSON.parse(files["manifest.json"])
		expect(manifest).toMatchObject({
			manifest_version: 3,
			permissions: ["declarativeNetRequest"],
			background: { service_worker: "worker.js" },
		})
		const prefix = "chrome.declarativeNetRequest.updateDynamicRules("
		expect(files["worker.js"].startsWith(prefix)).toBe(true)
		const update: unknown = JSON.parse(files["worker.js"].slice(prefix.length, -2))
		expect(update).toEqual({ removeRuleIds: [1], addRules: [clientHintsRule(156, "win32")] })
	})
})
