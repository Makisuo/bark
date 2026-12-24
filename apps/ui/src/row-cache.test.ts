import { hexOf, type Tab, TabId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { makeRowCache, sameTab } from "./row-cache.ts"
import { displayAddress, firstGlyph } from "./tabs.ts"

const tab = (overrides: Partial<Tab> = {}): Tab => ({
	id: TabId.make("a"),
	url: "https://a.example/",
	title: "A",
	zone: "Pinned",
	folder: null,
	favicon: null,
	tint: null,
	color: null,
	loading: false,
	canGoBack: false,
	canGoForward: false,
	audible: false,
	muted: false,
	problem: null,
	waking: false,
	asleep: false,
	snapshot: null,
	certificateError: false,
	name: null,
	pin: null,
	away: false,
	...overrides,
})

describe("sameTab", () => {
	it("holds for a tab sent again unchanged, as a new object", () => {
		expect(sameTab(tab(), tab())).toBe(true)
	})

	it("fails when anything the row shows changed", () => {
		expect(sameTab(tab(), tab({ title: "B" }))).toBe(false)
		expect(sameTab(tab(), tab({ loading: true }))).toBe(false)
		expect(sameTab(tab(), tab({ favicon: "bark-icon:1" }))).toBe(false)
		expect(sameTab(tab(), tab({ tint: hexOf({ r: 29, g: 155, b: 240 }) }))).toBe(false)
	})

	it("fails when a Pinned tab moves away from its pinned page, or its pin changes", () => {
		const pin = { url: "https://pin.example/", title: "Pin", favicon: null }
		expect(sameTab(tab({ pin }), tab({ pin: { ...pin } }))).toBe(true)
		expect(sameTab(tab({ pin }), tab({ pin, away: true }))).toBe(false)
		expect(sameTab(tab({ pin }), tab({ pin: { ...pin, url: "https://other.example/" } }))).toBe(false)
		expect(sameTab(tab({ pin }), tab({ pin: { ...pin, title: "Renamed" } }))).toBe(false)
		expect(sameTab(tab(), tab({ pin }))).toBe(false)
	})
})

describe("makeRowCache", () => {
	it("gives back the row drawn last time while its tab and deps hold", () => {
		const rows = makeRowCache<{ readonly title: string }>()
		const first = rows("a", tab(), [true, 3], () => ({ title: "A" }))
		const again = rows("a", tab(), [true, 3], () => ({ title: "drawn again" }))
		expect(again).toBe(first)
	})

	it("draws the row again when its tab or a dep changed", () => {
		const rows = makeRowCache<string>()
		rows("a", tab(), [true, 3], () => "first")
		expect(rows("a", tab({ title: "B" }), [true, 3], () => "retitled")).toBe("retitled")
		expect(rows("a", tab({ title: "B" }), [false, 3], () => "deselected")).toBe("deselected")
		expect(rows("a", tab({ title: "B" }), [false, 4], () => "moved")).toBe("moved")
	})

	it("keeps every row of a window with more tabs than it keeps of closed ones, and lets those go", () => {
		const rows = makeRowCache<{ readonly key: string }>()
		let drawn = 0
		const render = (keys: ReadonlyArray<string>) => {
			drawn = 0
			for (const key of keys)
				rows(key, tab(), [], () => {
					drawn++
					return { key }
				})
			return drawn
		}
		const open = Array.from({ length: 10_000 }, (_, i) => `open-${i}`)
		expect(render(open)).toBe(open.length)
		// It takes in how many there are as it goes round once.
		for (let i = 0; i < 3; i++) render(open)
		expect(render(open)).toBe(0)
		// Tabs that come and go take none of the room of those that stay, and are not kept for ever.
		for (let i = 0; i < 20; i++)
			render([...open, ...Array.from({ length: 1000 }, (_, at) => `gone-${i}-${at}`)])
		expect(render(open)).toBe(0)
		expect(render(["gone-0-0"])).toBe(1)
	})
})

describe("displayAddress", () => {
	it("shows a web page's host without www, asked once or again", () => {
		expect(displayAddress("https://www.example.com/path")).toBe("example.com")
		expect(displayAddress("https://www.example.com/path")).toBe("example.com")
	})

	it("shows other addresses whole, and a blank page as nothing", () => {
		expect(displayAddress("chrome://extensions")).toBe("chrome://extensions")
		expect(displayAddress("about:blank")).toBe("")
		expect(displayAddress("not a url")).toBe("not a url")
	})
})

describe("firstGlyph", () => {
	it("takes a whole character, however many code units it is", () => {
		expect(firstGlyph("Bark")).toBe("B")
		expect(firstGlyph("🎉 Party")).toBe("🎉")
		expect(firstGlyph("👩‍💻 Work")).toBe("👩‍💻")
		expect(firstGlyph("日本語")).toBe("日")
		expect(firstGlyph("")).toBe("")
	})
})
