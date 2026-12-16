import { describe, expect, it } from "vitest"
import {
	answeredKeys,
	linkDefaultOf,
	fullAddress,
	type LinkKeys,
	type LinkPlaces,
	linkClickOf,
	linkPreviewFill,
	linkPreviewWords,
	NO_LINK_KEYS,
	shortAddress,
} from "./link-preview.ts"

const keys = (held: Partial<LinkKeys>): LinkKeys => ({ ...NO_LINK_KEYS, ...held })
const everywhere: LinkPlaces = { peek: true, littleArc: true, split: true }
const url = "https://adblock-tester.com/ad-blockers"

describe("linkClickOf", () => {
	it("names what each held key does to a click, as Arc's preview does", () => {
		expect(linkClickOf(url, NO_LINK_KEYS, everywhere)).toBeNull()
		expect(linkClickOf(url, keys({ shift: true }), everywhere)).toBe("Peek")
		expect(linkClickOf(url, keys({ shift: true, alt: true }), everywhere)).toBe("Peek")
		expect(linkClickOf(url, keys({ alt: true }), everywhere)).toBe("SplitView")
		expect(linkClickOf(url, keys({ meta: true }), everywhere)).toBe("NewTab")
		expect(linkClickOf(url, keys({ meta: true, shift: true }), everywhere)).toBe("NewTabFocused")
		expect(linkClickOf(url, keys({ meta: true, alt: true }), everywhere)).toBe("LittleArc")
		expect(linkClickOf(url, keys({ meta: true, alt: true, shift: true }), everywhere)).toBe(
			"NewTabFocused",
		)
	})

	it("leaves ⌃-clicks, and links that are not web pages, to the page", () => {
		expect(linkClickOf(url, keys({ ctrl: true, shift: true }), everywhere)).toBeNull()
		expect(linkClickOf("mailto:a@example.com", keys({ shift: true }), everywhere)).toBeNull()
		expect(linkClickOf("javascript:void(0)", keys({ meta: true }), everywhere)).toBeNull()
		expect(linkClickOf("", keys({ shift: true }), everywhere)).toBeNull()
	})

	it("opens a tab in front where the tab has no Peek, Little Arc or Split View", () => {
		const none: LinkPlaces = { peek: false, littleArc: false, split: true }
		expect(linkClickOf(url, keys({ shift: true }), none)).toBe("NewTabFocused")
		expect(linkClickOf(url, keys({ meta: true, alt: true }), none)).toBe("SplitView")
		expect(linkClickOf(url, keys({ alt: true }), { ...none, split: false })).toBe("NewTabFocused")
		expect(linkClickOf(url, keys({ meta: true, alt: true }), { ...none, split: false })).toBe(
			"NewTabFocused",
		)
	})
})

describe("linkDefaultOf", () => {
	it("does as the engine would with a click it was not left: ⌥ downloads, ⌥⌘ a tab behind, ⇧ in front", () => {
		expect(linkDefaultOf(keys({ alt: true }))).toBe("Download")
		expect(linkDefaultOf(keys({ alt: true, shift: true }))).toBe("Download")
		expect(linkDefaultOf(keys({ alt: true, meta: true }))).toBe("TabBehind")
		expect(linkDefaultOf(keys({ shift: true }))).toBe("TabInFront")
	})
})

describe("answeredKeys", () => {
	it("is ⇧, ⌥ and ⌥⌘ (and ⌥⇧), never ⌃, a plain click, ⌘ or ⇧⌘", () => {
		expect(answeredKeys(keys({ shift: true }))).toBe(true)
		expect(answeredKeys(keys({ alt: true }))).toBe(true)
		expect(answeredKeys(keys({ alt: true, meta: true }))).toBe(true)
		expect(answeredKeys(keys({ alt: true, shift: true }))).toBe(true)
		expect(answeredKeys(NO_LINK_KEYS)).toBe(false)
		expect(answeredKeys(keys({ meta: true }))).toBe(false)
		expect(answeredKeys(keys({ meta: true, shift: true }))).toBe(false)
		expect(answeredKeys(keys({ shift: true, ctrl: true }))).toBe(false)
	})
})

describe("linkPreviewWords", () => {
	it("shows the address without its scheme or the slash ending its path", () => {
		expect(shortAddress("https://adblock-tester.com/ad-blockers/")).toBe("adblock-tester.com/ad-blockers")
		expect(shortAddress("http://example.com/")).toBe("example.com")
		expect(shortAddress("https://example.com/a/?q=1")).toBe("example.com/a/?q=1")
		expect(shortAddress("mailto:a@example.com")).toBe("mailto:a@example.com")
		expect(linkPreviewWords({ url, click: null })).toEqual({
			lead: "",
			emphasis: "",
			trail: "adblock-tester.com/ad-blockers",
		})
	})

	it("says what a click does, with the whole address bright", () => {
		expect(linkPreviewWords({ url, click: "Peek" })).toEqual({
			lead: "Open ",
			emphasis: url,
			trail: " in Peek",
		})
		const said = (click: Parameters<typeof linkPreviewWords>[0]["click"]) => {
			const { lead, emphasis, trail } = linkPreviewWords({ url: "https://fast.com/", click })
			return lead + emphasis + trail
		}
		expect(said("SplitView")).toBe("Open https://fast.com in Split View")
		expect(said("NewTab")).toBe("Open https://fast.com in a new tab")
		expect(said("NewTabFocused")).toBe("Open https://fast.com in a new tab and focus it")
		expect(said("LittleArc")).toBe("Open https://fast.com in a Little Arc")
		expect(fullAddress("https://fast.com/?q")).toBe("https://fast.com/?q")
		expect(fullAddress("https://fast.com/a/")).toBe("https://fast.com/a/")
	})
})

describe("linkPreviewFill", () => {
	it("is a dark shade of the space's colour, as Arc 1.177 draws it", () => {
		// Arc's capsule over a #f7d459 space measures (33, 26, 0).
		const fill = linkPreviewFill("#f7d459")
		const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(fill.slice(at, at + 2), 16))
		expect(Math.abs(r! - 33)).toBeLessThanOrEqual(2)
		expect(Math.abs(g! - 26)).toBeLessThanOrEqual(2)
		expect(b).toBeLessThanOrEqual(2)
	})

	it("is a neutral near-black for a grey space, or none", () => {
		expect(linkPreviewFill("#808080")).toBe("#121212")
		expect(linkPreviewFill(undefined)).toBe("#121212")
	})
})
