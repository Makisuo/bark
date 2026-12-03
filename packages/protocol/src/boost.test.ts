import { describe, expect, it } from "vitest"
import { type Boost, boostFor, boostHostOf, BoostId, emptyBoost } from "./boost.ts"

const boostOf = (host: string): Boost => emptyBoost(BoostId.make(host), host)

describe("boostHostOf", () => {
	it.each([
		["https://www.example.com/path?q=1", "example.com"],
		["http://Mail.Example.com:8080/", "mail.example.com"],
		["https://user:secret@example.com/", "example.com"],
		["https://example.com./", "example.com"],
		["https://[::1]:3000/", "[::1]"],
	])("finds the site of %s", (url, host) => {
		expect(boostHostOf(url)).toBe(host)
	})

	it.each([["about:blank"], ["file:///Users/me/page.html"], ["chrome-extension://abc/popup.html"], [""]])(
		"has no site for %s",
		(url) => {
			expect(boostHostOf(url)).toBeNull()
		},
	)
})

describe("boostFor", () => {
	const boosts = [boostOf("example.com"), boostOf("mail.example.com")]

	it("covers the site's subdomains", () => {
		expect(boostFor(boosts, "https://docs.example.com/")?.host).toBe("example.com")
	})

	it("picks the boost of the closest domain", () => {
		expect(boostFor(boosts, "https://inbox.mail.example.com/")?.host).toBe("mail.example.com")
	})

	it("does not take a host that only ends in the same letters", () => {
		expect(boostFor(boosts, "https://notexample.com/")).toBeUndefined()
	})

	it("has nothing for a page without a site", () => {
		expect(boostFor(boosts, "about:blank")).toBeUndefined()
	})
})
