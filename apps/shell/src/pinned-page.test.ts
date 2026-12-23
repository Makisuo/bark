import { TabId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import {
	atPin,
	historyGoingTo,
	pinIn,
	pinOf,
	pinOnPage,
	previousTab,
	samePage,
	tabAfterClosing,
} from "./pinned-page.ts"

const page = { url: "https://mail.example/inbox", title: "Inbox", favicon: "https://mail.example/icon.png" }

describe("pins", () => {
	it("pins a tab coming into Pinned or Favorites to its page, keeps one it has, and drops it in Today", () => {
		expect(pinIn("Pinned", null, () => page)).toEqual({ ...page, landed: null })
		const kept = pinOf({ ...page, url: "https://mail.example/" })
		expect(pinIn("Favorite", kept, () => page)).toBe(kept)
		expect(pinIn("Today", kept, () => page)).toBeNull()
	})

	it("counts the page a redirecting pin landed on as home, and anything else as away", () => {
		const pin = { ...pinOf(page), landed: "https://mail.example/inbox?u=0" }
		expect(atPin(pin, page.url)).toBe(true)
		expect(atPin(pin, "https://mail.example/inbox?u=0")).toBe(true)
		expect(atPin(pin, "https://mail.example/sent")).toBe(false)
		expect(atPin(null, "https://anything.example/")).toBe(true)
		// A fragment is a place on the page, not another page.
		expect(atPin(pin, "https://mail.example/inbox#starred")).toBe(true)
		expect(atPin(pin, "https://mail.example/inbox?u=0#all")).toBe(true)
		expect(samePage("https://a.example/#x", "https://a.example/")).toBe(true)
		expect(samePage("https://a.example/a", "https://a.example/b")).toBe(false)
	})

	it("takes the title and icon its page names while on it, and keeps them once away", () => {
		const bare = pinOf({ url: page.url, title: "", favicon: null })
		expect(pinOnPage(bare, page)).toMatchObject({ title: "Inbox", favicon: page.favicon })
		const named = pinOf(page)
		expect(pinOnPage(named, { url: "https://mail.example/sent", title: "Sent", favicon: null })).toBe(
			named,
		)
		// A page that has not named itself yet leaves the pin as it was.
		expect(pinOnPage(named, { url: page.url, title: "", favicon: null })).toBe(named)
	})

	it("keeps its own title and icon on a sign-in page it redirected to on another site", () => {
		const bare = { ...pinOf({ url: "https://mail.example/", title: "", favicon: null }) }
		const signIn = { ...bare, landed: "https://accounts.example/signin" }
		const there = {
			url: "https://accounts.example/signin",
			title: "Sign in",
			favicon: "https://accounts.example/i.png",
		}
		expect(pinOnPage(signIn, there)).toBe(signIn)
		// `example.com` to `www.example.com` is the same site, and names the pin.
		const www = {
			...pinOf({ url: "https://example.com/", title: "", favicon: null }),
			landed: "https://www.example.com/",
		}
		expect(
			pinOnPage(www, { url: "https://www.example.com/", title: "Example", favicon: null }),
		).toMatchObject({
			title: "Example",
		})
	})
})

describe("historyGoingTo", () => {
	it("adds the pinned page after the one a sleeping tab is on, letting Forward go", () => {
		const history = {
			entries: [
				{ url: "https://a.example/", title: "A" },
				{ url: "https://b.example/", title: "B" },
				{ url: "https://c.example/", title: "C" },
			],
			index: 1,
		}
		expect(historyGoingTo(history, "https://pin.example/", "Pin")).toEqual({
			entries: [
				{ url: "https://a.example/", title: "A" },
				{ url: "https://b.example/", title: "B" },
				{ url: "https://pin.example/", title: "Pin" },
			],
			index: 2,
		})
		expect(historyGoingTo(null, "https://pin.example/", "Pin")).toBeNull()
	})
})

describe("previousTab", () => {
	const id = TabId.make
	it("picks the tab used last, passing over closed Favorites and Pinned tabs but not sleeping Today ones", () => {
		const candidates = [
			{ id: id("closing"), zone: "Pinned" as const, awake: true, shownAt: 50 },
			{ id: id("old-today"), zone: "Today" as const, awake: false, shownAt: 10 },
			{ id: id("closed-pin"), zone: "Pinned" as const, awake: false, shownAt: 40 },
			{ id: id("open-favorite"), zone: "Favorite" as const, awake: true, shownAt: 20 },
			{ id: id("recent-today"), zone: "Today" as const, awake: false, shownAt: 30 },
		]
		expect(previousTab(candidates, id("closing"))).toBe("recent-today")
		expect(previousTab(candidates.slice(0, 1), id("closing"))).toBeUndefined()
	})
	it("puts a tab opened in the background and never shown after every tab that was", () => {
		const candidates = [
			{ id: id("closing"), zone: "Pinned" as const, awake: true, shownAt: 50 },
			{ id: id("never-shown"), zone: "Today" as const, awake: true, shownAt: null },
			{ id: id("used"), zone: "Today" as const, awake: false, shownAt: 10 },
		]
		expect(previousTab(candidates, id("closing"))).toBe("used")
		expect(previousTab([candidates[0]!, candidates[1]!], id("closing"))).toBe("never-shown")
	})
})

describe("tabAfterClosing", () => {
	const id = TabId.make
	const pin = (name: string, awake: boolean, shownAt: number) => ({
		id: id(name),
		zone: "Pinned" as const,
		awake,
		shownAt,
	})
	const today = (name: string, shownAt: number) => ({
		id: id(name),
		zone: "Today" as const,
		awake: false,
		shownAt,
	})
	it("picks the Today tab at the closed one's place, or the one above it, whenever it was used", () => {
		const candidates = [pin("open-pin", true, 90), today("a", 10), today("b", 50), today("c", 20)]
		expect(tabAfterClosing(candidates, id("b"))).toBe("c")
		expect(tabAfterClosing(candidates, id("c"))).toBe("b")
	})
	it("picks the open pinned tab used last once no Today tab is left", () => {
		const candidates = [
			pin("used", true, 30),
			pin("open", true, 20),
			pin("closed", false, 40),
			today("last", 50),
		]
		expect(tabAfterClosing(candidates, id("last"))).toBe("used")
	})
	it("picks none when every pinned tab left is closed", () => {
		expect(tabAfterClosing([pin("closed", false, 40), today("last", 50)], id("last"))).toBeNull()
	})
})
