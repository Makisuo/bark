import { ARC_SITE_SEARCHES, type SiteSearch } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { selectionStep } from "./palette-keys.ts"
import {
	hostOf,
	offeredScope,
	offersTabScope,
	PaletteScope,
	scopeHint,
	scopeName,
	textBeforeScope,
} from "./palette-scope.ts"

const found = ARC_SITE_SEARCHES.find((each) => each.name === "YouTube")
if (found === undefined) throw new Error("Arc's list has YouTube")
const youtube: SiteSearch = found

describe("offersTabScope", () => {
	// Cra #49: percentAloneOffersTheScope.
	it.each([
		["%", true],
		[" % ", true],
		["%a", false],
		["50%", false],
		["%%", false],
		["", false],
	])("%j offers it: %s", (query, offered) => {
		expect(offersTabScope(query)).toBe(offered)
	})
})

describe("offeredScope", () => {
	it("offers the actions with nothing typed, the tabs for %, and a site for its keyword", () => {
		expect(offeredScope("", null, [])).toEqual(PaletteScope.cases.Actions.make({}))
		expect(offeredScope("%", null, [])).toEqual(PaletteScope.cases.Tabs.make({}))
		expect(offeredScope("youtu", "youtube.com", [])).toEqual(
			PaletteScope.cases.Site.make({ site: youtube }),
		)
		expect(offeredScope("how to", null, [])).toBeNull()
	})

	it("offers the user's keyword", () => {
		const docs: SiteSearch = {
			name: "Docs",
			keyword: "d",
			template: "https://docs.example/?q=%s",
			color: null,
		}
		expect(offeredScope("d", null, [docs])).toEqual(PaletteScope.cases.Site.make({ site: docs }))
	})
})

describe("a scope's words", () => {
	const site = PaletteScope.cases.Site.make({ site: youtube })
	it.each([
		[PaletteScope.cases.Tabs.make({}), "Search Tabs", "Tabs", "%"],
		[PaletteScope.cases.Actions.make({}), null, "Actions", ""],
		[site, "Search YouTube", "YouTube", "youtube.com"],
	])("%o hints %s, is called %s and gives back %j", (scope, hint, name, before) => {
		expect(scopeHint(scope)).toBe(hint)
		expect(scopeName(scope)).toBe(name)
		expect(textBeforeScope(scope)).toBe(before)
	})
})

describe("hostOf", () => {
	it.each([
		["https://www.YouTube.com/watch?v=1", "youtube.com"],
		["http://localhost:3000/", "localhost:3000"],
		["about:blank", null],
	])("%s is on %s", (url, host) => {
		expect(hostOf(url)).toBe(host)
	})
})

describe("selectionStep", () => {
	const none = { ctrl: false, alt: false, meta: false, shift: false }
	const ctrl = { ...none, ctrl: true }
	// Cra #1102: ⌃J ⌃J ⌃K went to the second row, the third, then the second again.
	it.each([
		["ArrowDown", none, 1],
		["ArrowUp", none, -1],
		["j", ctrl, 1],
		["n", ctrl, 1],
		["k", ctrl, -1],
		["p", ctrl, -1],
		["J", ctrl, 1],
		["j", none, undefined],
		["a", ctrl, undefined],
		["ArrowDown", { ...none, shift: true }, undefined],
		["j", { ...ctrl, meta: true }, undefined],
	])("%s with %o moves %s", (key, modifiers, by) => {
		expect(selectionStep(key, modifiers)).toBe(by)
	})
})
