import { describe, expect, it } from "vitest"
import { PassThrough } from "node:stream"
import { pathToFileURL } from "node:url"
import { followLaunchLinks, isLinkLine, linkFromOtherApp, linkInbox } from "./links.ts"

describe("Links from other apps", () => {
	it("wait for the browser, then reach it as they come", () => {
		const inbox = linkInbox()
		inbox.deliver("https://a.example/")
		inbox.deliver("https://b.example/")
		const opened: Array<string> = []
		inbox.take((url) => opened.push(url))
		inbox.deliver("https://c.example/")
		expect(opened).toEqual(["https://a.example/", "https://b.example/", "https://c.example/"])
	})

	it("reach the browser with the app each came from, those that waited too", () => {
		const inbox = linkInbox()
		inbox.deliver("https://a.example/", "501:1")
		const opened: Array<readonly [string, string | undefined]> = []
		inbox.take((url, from) => opened.push([url, from]))
		inbox.deliver("https://b.example/")
		inbox.deliver("https://c.example/", "502:1")
		expect(opened).toEqual([
			["https://a.example/", "501:1"],
			["https://b.example/", undefined],
			["https://c.example/", "502:1"],
		])
	})

	it("are web links and web pages on disk, and nothing else", () => {
		expect(linkFromOtherApp("open-url https://a.example/path?q=1")).toEqual({
			url: "https://a.example/path?q=1",
			from: undefined,
		})
		expect(linkFromOtherApp("open-url javascript:alert(1)")).toBeUndefined()
		expect(linkFromOtherApp("open-url file:///tmp/page.html")).toBeUndefined()
		expect(linkFromOtherApp("open-file /Users/me/My Page.html")?.url).toBe(
			pathToFileURL("/Users/me/My Page.html").href,
		)
		expect(linkFromOtherApp("open-file relative.html")).toBeUndefined()
		expect(linkFromOtherApp("motion reduce")).toBeUndefined()
	})

	it("name the app that was in front, and are refused as without one", () => {
		expect(linkFromOtherApp("from 501:1 open-url https://a.example/?q=open-url x")).toEqual({
			url: "https://a.example/?q=open-url x",
			from: "501:1",
		})
		expect(linkFromOtherApp("from 501:1 open-file /Users/me/My Page.html")).toEqual({
			url: pathToFileURL("/Users/me/My Page.html").href,
			from: "501:1",
		})
		expect(linkFromOtherApp("from 501:1 open-url javascript:alert(1)")).toBeUndefined()
		expect(linkFromOtherApp("from 501:1 motion reduce")).toBeUndefined()
		// A refused link is still a link's line: nothing else reads it.
		expect(isLinkLine("from 501:1 open-url javascript:alert(1)")).toBe(true)
		expect(isLinkLine("open-file relative.html")).toBe(true)
		expect(isLinkLine("motion reduce")).toBe(false)
	})
})

describe("Links the launcher heard once the shell had started", () => {
	it("arrive one line each, until the launcher goes", async () => {
		const input = new PassThrough()
		const opened: Array<string> = []
		const lines = followLaunchLinks(input, (url) => opened.push(url))
		const closed = new Promise((resolve) => lines.once("close", resolve))
		input.write("open-url https://late.example/\nopen-url javascript:alert(1)\n")
		input.end("open-file /Users/me/page.html\n")
		await closed
		expect(opened).toEqual(["https://late.example/", pathToFileURL("/Users/me/page.html").href])
	})
})
