import { ARC_SITE_SEARCHES, type SiteSearch } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { hostOf, offeredScope, offersTabScope, PaletteScope, scopeHint, scopeName } from "./palette-scope.ts"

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
		[PaletteScope.cases.Tabs.make({}), "Search Tabs", "Tabs"],
		[PaletteScope.cases.Actions.make({}), null, "Actions"],
		[site, "Search YouTube", "YouTube"],
	])("%o hints %s and is called %s", (scope, hint, name) => {
		expect(scopeHint(scope)).toBe(hint)
		expect(scopeName(scope)).toBe(name)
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
