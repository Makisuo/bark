import { describe, expect, it } from "vitest"
import { readAgentSites, sensitiveHost } from "./sites.ts"

describe("sensitiveHost", () => {
	it("asks about a listed site and its subdomains", () => {
		expect(sensitiveHost("https://www.paypal.com/myaccount", {})).toBe("www.paypal.com")
		expect(sensitiveHost("https://paypal.com/", {})).toBe("paypal.com")
	})

	it("does not take a look-alike for a listed site", () => {
		expect(sensitiveHost("https://notpaypal.com/", {})).toBeNull()
	})

	it("asks about any host that calls itself a bank", () => {
		expect(sensitiveHost("https://online.mybank.example/", {})).toBe("online.mybank.example")
		expect(sensitiveHost("https://bankstreet.example/", {})).toBe("bankstreet.example")
	})

	it("lets ordinary sites and pages without a host through", () => {
		expect(sensitiveHost("https://example.com/", {})).toBeNull()
		expect(sensitiveHost("about:blank", {})).toBeNull()
		expect(sensitiveHost("not a url", {})).toBeNull()
	})

	it("adds the user's sites, with *. meaning only subdomains", () => {
		const sites = { ask: ["intranet.example.com", "*.corp.example"] }
		expect(sensitiveHost("https://intranet.example.com/", sites)).toBe("intranet.example.com")
		expect(sensitiveHost("https://wiki.corp.example/", sites)).toBe("wiki.corp.example")
		expect(sensitiveHost("https://corp.example/", sites)).toBeNull()
	})

	it("sees through a trailing dot and view-source:", () => {
		expect(sensitiveHost("https://chase.com./", {})).toBe("chase.com")
		expect(sensitiveHost("https://www.chase.com../login", {})).toBe("www.chase.com")
		expect(sensitiveHost("view-source:https://chase.com/", {})).toBe("chase.com")
	})

	it("lets the user allow a site from the list", () => {
		expect(sensitiveHost("https://www.paypal.com/", { allow: ["paypal.com"] })).toBeNull()
	})
})

describe("readAgentSites", () => {
	it("reads the user's file and ignores one it cannot read", () => {
		expect(readAgentSites('{"ask":["a.example"]}').ask).toEqual(["a.example"])
		expect(readAgentSites("{oops")).toEqual({})
		expect(readAgentSites(undefined)).toEqual({})
	})
})
