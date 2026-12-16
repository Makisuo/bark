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
	it("loads the link the Little Arc opened, not the other site its redirects ended on", () => {
		const opened = "https://app.example/invite/42"
		const shown = "https://login.example/sso?state=x"
		expect(littleMoveAddress({ opened, shown, elsewhere: true, wentOn: false })).toBe(opened)
	})

	it("loads the page shown while it stays on the link's site, or once it went on from that link", () => {
		// The page moved itself on: `history.replaceState`, or `location.replace` on its own site.
		expect(
			littleMoveAddress({
				opened: "https://docs.example/d/1",
				shown: "https://docs.example/d/1/edit#heading=h.2",
				elsewhere: false,
				wentOn: false,
			}),
		).toBe("https://docs.example/d/1/edit#heading=h.2")
		expect(
			littleMoveAddress({
				opened: "https://a.example/",
				shown: "https://b.example/next",
				elsewhere: true,
				wentOn: true,
			}),
		).toBe("https://b.example/next")
	})

	it("loads the link while the page shows nothing yet, and a blank page with neither", () => {
		expect(
			littleMoveAddress({ opened: "https://a.example/", shown: "", elsewhere: false, wentOn: false }),
		).toBe("https://a.example/")
		expect(littleMoveAddress({ opened: null, shown: "", elsewhere: false, wentOn: false })).toBe(
			"about:blank",
		)
	})
})
