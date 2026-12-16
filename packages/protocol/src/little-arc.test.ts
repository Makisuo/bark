import { describe, expect, it } from "vitest"
import {
	LITTLE_MOVE_MENU_EMPTY,
	littleLoadsInPlace,
	littleMoveAddress,
	littleMoveListHeight,
	littleMoveRows,
} from "./little-arc.ts"

const profiles = [
	{ id: "a", name: "Personal" },
	{ id: "b", name: "Work" },
	{ id: "c", name: "Side Projects" },
	{ id: "d", name: "Workshop" },
]

describe("littleMoveRows", () => {
	it("lists the Little Arc's own profile first, then the rest in the sidebar's order", () => {
		expect(littleMoveRows(profiles, "c", "").map((each) => each.id)).toEqual(["c", "a", "b", "d"])
	})

	it("keeps the profiles whose name has the search in it, whatever its case", () => {
		expect(littleMoveRows(profiles, "a", " WORK").map((each) => each.name)).toEqual(["Work", "Workshop"])
		expect(littleMoveRows(profiles, "a", "nothing")).toEqual([])
	})
})

describe("littleMoveListHeight", () => {
	it("is 46 a row up to 350, then scrolls, and 64 for No results", () => {
		expect(littleMoveListHeight(1)).toBe(46)
		expect(littleMoveListHeight(7)).toBe(322)
		expect(littleMoveListHeight(10)).toBe(350)
		expect(littleMoveListHeight(0)).toBe(LITTLE_MOVE_MENU_EMPTY)
	})
})

describe("littleMoveAddress", () => {
	it("loads the link the Little Arc opened, not where its redirects ended", () => {
		const opened = "https://app.example/invite/42"
		expect(littleMoveAddress({ opened, shown: "https://login.example/sso?state=x", wentOn: false })).toBe(
			opened,
		)
	})

	it("loads the page shown once the page went on from that link", () => {
		expect(
			littleMoveAddress({
				opened: "https://a.example/",
				shown: "https://a.example/next",
				wentOn: true,
			}),
		).toBe("https://a.example/next")
		expect(littleMoveAddress({ opened: null, shown: "", wentOn: false })).toBe("about:blank")
	})
})

describe("littleLoadsInPlace", () => {
	it("keeps a link that asks for a tab in front in the Little Arc, a web page or a file", () => {
		expect(littleLoadsInPlace("https://a.example/", true)).toBe(true)
		expect(littleLoadsInPlace("file:///tmp/page.html", true)).toBe(true)
		expect(littleLoadsInPlace("about:blank", true)).toBe(false)
		expect(littleLoadsInPlace("https://a.example/", false)).toBe(false)
	})
})
