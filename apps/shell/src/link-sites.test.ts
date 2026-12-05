import { describe, expect, it } from "vitest"
import { isWebLink, linksIn, opensFromPage, sameSite, siteOf } from "./link-sites.ts"

describe("linksIn", () => {
	it("keeps only the web links from a command line", () => {
		const argv = [
			"/Applications/Bark.app/Contents/MacOS/Bark",
			"--flag",
			".",
			"https://a.example/x",
			"mailto:a@b.c",
		]
		expect(linksIn(argv)).toEqual(["https://a.example/x"])
	})
})

describe("opensFromPage", () => {
	it("opens the web, a page's blob and other apps' links in a tab, and nothing of the computer's", () => {
		expect(opensFromPage("https://a.example/x")).toBe(true)
		expect(opensFromPage("blob:https://a.example/1234")).toBe(true)
		expect(opensFromPage("about:blank")).toBe(true)
		expect(opensFromPage("")).toBe(true)
		expect(opensFromPage("zoommtg://zoom.us/join")).toBe(true)
		expect(opensFromPage("file:///etc/passwd")).toBe(false)
		expect(opensFromPage("JavaScript:alert(1)")).toBe(false)
		expect(opensFromPage("data:text/html,<h1>hi</h1>")).toBe(false)
		expect(opensFromPage("view-source:https://a.example")).toBe(false)
		expect(opensFromPage("chrome://settings")).toBe(false)
		expect(opensFromPage("not a url")).toBe(false)
	})
})

describe("isWebLink", () => {
	it("takes http and https and nothing else", () => {
		expect(isWebLink("http://a.example")).toBe(true)
		expect(isWebLink("file:///etc/passwd")).toBe(false)
		expect(isWebLink("javascript:alert(1)")).toBe(false)
		expect(isWebLink("not a url")).toBe(false)
	})
})

describe("siteOf", () => {
	it("is the last two labels of the host", () => {
		expect(siteOf("https://mail.google.com/x")).toBe("google.com")
		expect(siteOf("https://github.com")).toBe("github.com")
	})

	it("keeps a third label under a country's second-level domain", () => {
		expect(siteOf("https://www.bbc.co.uk/news")).toBe("bbc.co.uk")
		expect(siteOf("https://shop.example.com.au")).toBe("example.com.au")
	})

	it("keeps two labels under a two-letter domain anyone registers in", () => {
		expect(siteOf("https://docs.bun.sh/x")).toBe("bun.sh")
		expect(siteOf("https://app.fly.io")).toBe("fly.io")
	})

	it("is the address itself for an IP address", () => {
		expect(siteOf("http://127.0.0.1:3000")).toBe("127.0.0.1")
	})

	it("has none for a page that is not on the web", () => {
		expect(siteOf("about:blank")).toBeNull()
	})
})

describe("sameSite", () => {
	it("treats subdomains of one site as the same site", () => {
		expect(sameSite("https://mail.google.com", "https://docs.google.com/d/1")).toBe(true)
		expect(sameSite("https://github.com/pulls", "https://example.com")).toBe(false)
	})
})
