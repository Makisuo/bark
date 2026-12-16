import { describe, expect, it } from "vitest"
import { BUNDLED_DOMAINS } from "./bundled-list.ts"
import { mergeLists, parseFilterList, ruleCount, verdictOf } from "./filters.ts"
import { blockingScript } from "./page-script.ts"

const page = "https://news.example/article"

describe("filter lists", () => {
	it("reads hosts files, plain domains and domain rules, leaving out the machine's own names", () => {
		const list = parseFilterList(
			[
				"# AdAway",
				"127.0.0.1  localhost",
				"::1 localhost",
				"0.0.0.0 ads.tracker.test # inline comment",
				"127.0.0.1 metrics.vendor.test pixel.vendor.test",
				"beacon.other.test",
				"||cdn-ads.test^",
				"||thirds.test^$third-party",
				"@@||ok.tracker.test^",
				"! a comment",
				"[Adblock Plus 2.0]",
			].join("\n"),
		)
		expect([...list.blocked].toSorted()).toEqual([
			"ads.tracker.test",
			"beacon.other.test",
			"cdn-ads.test",
			"metrics.vendor.test",
			"pixel.vendor.test",
			"thirds.test",
		])
		expect([...list.allowed]).toEqual(["ok.tracker.test"])
		expect(list.skipped).toBe(0)
	})

	it("blocks a listed domain's subdomains, and lets through what an exception names", () => {
		const list = parseFilterList("tracker.test\n@@||safe.tracker.test^")
		expect(verdictOf(list, new Set(), "https://tracker.test/p.gif", page)).toBe("Blocked")
		expect(verdictOf(list, new Set(), "https://a.b.tracker.test/p.js", page)).toBe("Blocked")
		expect(verdictOf(list, new Set(), "https://safe.tracker.test/p.js", page)).toBe("Allowed")
		expect(verdictOf(list, new Set(), "https://deep.safe.tracker.test/p.js", page)).toBe("Allowed")
		// A name that only ends the same way is another domain.
		expect(verdictOf(list, new Set(), "https://notatracker.test/p.js", page)).toBe("Unlisted")
		expect(verdictOf(list, new Set(), "https://tracker.test.example/p.js", page)).toBe("Unlisted")
		expect(verdictOf(list, new Set(), "data:text/plain,tracker.test", page)).toBe("Unlisted")
	})

	it("loads a listed site's own requests on its own pages, and everything on a paused site", () => {
		const list = parseFilterList("tracker.test")
		expect(
			verdictOf(list, new Set(), "https://cdn.tracker.test/app.js", "https://www.tracker.test/"),
		).toBe("FirstParty")
		expect(verdictOf(list, new Set(["news.example"]), "https://tracker.test/p.gif", page)).toBe("Paused")
		// A pause is for the exact host.
		expect(verdictOf(list, new Set(["example"]), "https://tracker.test/p.gif", page)).toBe("Blocked")
	})

	it("keeps hiding, scriptlets and procedural rules per site, and counts what it cannot apply", () => {
		const list = parseFilterList(
			[
				"##.ad-banner",
				"news.example,blog.example##.sponsored",
				"news.example#@#.ad-banner",
				"youtube.com##+js(json-prune, playerResponse.adPlacements, playerResponse)",
				"x.com##+js(set-constant, ads\\, more, false)",
				'x.com#?#div[data-testid="cellInnerDiv"]:has-text(/^Ad$/)',
				"x.com##article:has-text(Promoted)",
				"##+js(set-constant, everywhere, 1)",
				"~news.example##.not-here",
				"/banner/*$image",
				"!#if env_firefox",
				"firefox.example##.only-firefox",
				"!#endif",
				"!#if env_chromium",
				"chromium.example##.chromium-only",
				"!#endif",
			].join("\n"),
		)
		expect(list.hidden).toEqual([".ad-banner"])
		expect(list.hiddenOn.get("news.example")).toEqual([".sponsored"])
		expect(list.hiddenOn.get("blog.example")).toEqual([".sponsored"])
		expect(list.hiddenOn.get("chromium.example")).toEqual([".chromium-only"])
		expect(list.hiddenOn.has("firefox.example")).toBe(false)
		expect(list.shownOn.get("news.example")).toEqual([".ad-banner"])
		expect(list.scriptlets.get("youtube.com")).toEqual([
			["json-prune", "playerResponse.adPlacements", "playerResponse"],
		])
		expect(list.scriptlets.get("x.com")).toEqual([["set-constant", "ads, more", "false"]])
		expect(list.procedural.get("x.com")).toEqual([
			'div[data-testid="cellInnerDiv"]:has-text(/^Ad$/)',
			"article:has-text(Promoted)",
		])
		// The generic scriptlet, the `~site` rule and the path rule.
		expect(list.skipped).toBe(3)
	})

	it("counts each rule once across lists", () => {
		const one = parseFilterList("a.test\nb.test\n##.ad")
		const two = parseFilterList("b.test\nc.test\n##.ad\nsite.test##.promo")
		const merged = mergeLists([one, two])
		expect([...merged.blocked].toSorted()).toEqual(["a.test", "b.test", "c.test"])
		expect(ruleCount(merged)).toBe(5)
	})

	it("blocks known trackers with the bundled list alone", () => {
		const bundled = parseFilterList(BUNDLED_DOMAINS)
		expect(bundled.blocked.size).toBeGreaterThan(20_000)
		expect(bundled.skipped).toBe(0)
		expect(verdictOf(bundled, new Set(), "https://ad.doubleclick.net/ddm/ad.js", page)).toBe("Blocked")
		expect(verdictOf(bundled, new Set(), "https://example.org/", page)).toBe("Unlisted")
	})

	it("ships the bundled list as bare domains, which the shell reads a line at a time", () => {
		const bundled = parseFilterList(BUNDLED_DOMAINS)
		const lines = BUNDLED_DOMAINS.split("\n").filter((each) => each !== "")
		expect(lines).toHaveLength(bundled.blocked.size)
		expect(lines.every((each) => bundled.blocked.has(each))).toBe(true)
		expect(bundled.allowed.size + bundled.hidden.length + bundled.scriptlets.size).toBe(0)
	})

	it("reads `!#if` blocks as uBlock Origin does on Chromium, with `!#else`, `!` and `&&`", () => {
		const list = parseFilterList(
			[
				"!#if env_firefox",
				"firefox.example",
				"!#else",
				"chromium.example",
				"!#endif",
				"!#if !env_chromium",
				"not-chromium.example",
				"!#endif",
				"!#if env_chromium && env_mobile",
				"mobile.example",
				"!#endif",
				"!#if env_chromium && !env_mobile",
				"desktop.example",
				"!#if env_safari",
				"nested-safari.example",
				"!#endif",
				"!#endif",
				"!#if (env_firefox || env_chromium)",
				"either.example",
				"!#endif",
			].join("\n"),
		)
		expect([...list.blocked].sort()).toEqual(["chromium.example", "desktop.example", "either.example"])
	})

	it("takes a hosts file's `##` headings for comments, and a generic `#@#` for every site", () => {
		const list = parseFilterList(
			["## Ads", "#### ####", "### heading", "##.ad", "#@#.ad", "##.banner", "news.example##.ad"].join(
				"\n",
			),
		)
		expect(list.hidden).toEqual([".ad", ".banner"])
		expect(list.shownOn.get("*")).toEqual([".ad"])
		const script = blockingScript(list, [])
		expect(script).toContain('"g":[".banner"]')
		// The generic exception keeps `.ad` on a site that hides it too, and goes no further than that.
		expect(script).toContain('"h":{"news.example":[]}')
		expect(script).toContain('"x":{}')
	})

	it("reads `###id` and `#@##id` as hiding an id and keeping it, not as comments", () => {
		const list = parseFilterList(["###ad-banner", "#@##ad-banner", "###sidebar-ad"].join("\n"))
		expect(list.hidden).toEqual(["#ad-banner", "#sidebar-ad"])
		expect(list.shownOn.get("*")).toEqual(["#ad-banner"])
		expect(blockingScript(list, [])).toContain('"g":["#sidebar-ad"]')
	})

	it("keeps `:style` and `:xpath` rules for the page script", () => {
		const list = parseFilterList(
			[
				"site.example##body:style(overflow: auto !important)",
				'site.example##:xpath(//div[@id="ad"])',
			].join("\n"),
		)
		expect(list.procedural.get("site.example")).toEqual([
			"body:style(overflow: auto !important)",
			':xpath(//div[@id="ad"])',
		])
	})
})
