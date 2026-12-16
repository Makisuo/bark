import { describe, expect, it } from "vitest"
import { BUNDLED_DOMAINS } from "./bundled-list.ts"
import { mergeLists, parseFilterList, ruleCount, verdictOf } from "./filters.ts"
import { blockingScripts } from "./page-script.ts"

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
		// A paused site's subdomains are paused too, and no other site.
		expect(
			verdictOf(
				list,
				new Set(["news.example"]),
				"https://tracker.test/p.gif",
				"https://m.news.example/",
			),
		).toBe("Paused")
		expect(verdictOf(list, new Set(["other.example"]), "https://tracker.test/p.gif", page)).toBe(
			"Blocked",
		)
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
		expect(list.hiddenOn.get("chromium:chromium.example")).toEqual([".chromium-only"])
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
		const { isolated } = blockingScripts(list)
		expect(isolated).toContain('"g":".banner"')
		// The generic exception keeps `.ad` on a site that hides it too, so that site has nothing left.
		expect(isolated).toContain('"i":""')
	})

	it("reads `###id` and `#@##id` as hiding an id and keeping it, not as comments", () => {
		const list = parseFilterList(["###ad-banner", "#@##ad-banner", "###sidebar-ad"].join("\n"))
		expect(list.hidden).toEqual(["#ad-banner", "#sidebar-ad"])
		expect(list.shownOn.get("*")).toEqual(["#ad-banner"])
		expect(blockingScripts(list).isolated).toContain('"g":"#sidebar-ad"')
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

	it("lets through what an exception names on the sites it names, as a list's authors exempted them", () => {
		const list = parseFilterList(
			[
				"||imasdk.googleapis.com^",
				"||ads.example^",
				"@@||imasdk.googleapis.com/js/sdkloader/ima3.js$third-party,domain=bbc.com|tubi.tv|~sport.bbc.com",
				"@@||ads.example/*/player^",
				"@@||ads.example^$csp=script-src 'none'",
				"@@||ads.example^$domain=example.*",
				"@@/banner/*$removeparam",
				"@@/^https:\\/\\/ads\\.example\\/v[0-9]+\\//",
			].join("\n"),
		)
		const ima = "https://imasdk.googleapis.com/js/sdkloader/ima3.js"
		expect(verdictOf(list, new Set(), ima, "https://www.bbc.com/news")).toBe("Excepted")
		expect(verdictOf(list, new Set(), ima, "https://tubi.tv/movies")).toBe("Excepted")
		expect(verdictOf(list, new Set(), ima, "https://sport.bbc.com/")).toBe("Blocked")
		expect(verdictOf(list, new Set(), ima, page)).toBe("Blocked")
		expect(
			verdictOf(list, new Set(), "https://imasdk.googleapis.com/pal.js", "https://www.bbc.com/"),
		).toBe("Blocked")
		expect(verdictOf(list, new Set(), "https://cdn.ads.example/v2/player?id=1", page)).toBe("Excepted")
		expect(verdictOf(list, new Set(), "https://cdn.ads.example/v2/players", page)).toBe("Blocked")
		// An exception for something other than loading, on sites Bark cannot read, or a regular
		// expression, lets nothing through.
		expect(verdictOf(list, new Set(), "https://ads.example/x.js", page)).toBe("Blocked")
		expect(verdictOf(list, new Set(), "https://ads.example/v2/x.js", page)).toBe("Blocked")
		expect(list.skipped).toBe(4)
	})

	it("keeps an exception narrowed to a kind of request by its address or sites, and skips a whole host's", () => {
		// Lines from the optional lists. Bark cannot tell a request's kind or party, so it lets the first three
		// through for every kind, as their addresses and sites keep them narrow; the last ones, dropped to
		// a whole host, would let it through everywhere, so they are skipped.
		const list = parseFilterList(
			[
				"||fwmrm.net^",
				"||ads.roblox.com^",
				"||imasdk.googleapis.com^",
				"||ads.google.com^",
				"||ads.twitter.com^",
				"||ads.pinterest.com^",
				"||ads.taboola.com^",
				"@@||adm.fwmrm.net^*/videoadrenderer.$object,domain=cnbc.com|nbcnews.com",
				"@@||ads.roblox.com/v1/sponsored-pages$xmlhttprequest,domain=roblox.com",
				"@@||imasdk.googleapis.com/js/sdkloader/ima3.js$script,domain=media.oadts.com",
				"@@||ads.google.com^$popup",
				"@@||ads.twitter.com^$~third-party",
				"@@||ads.pinterest.com^$1p",
				"@@||ads.taboola.com^$script,image,domain=~example.com",
			].join("\n"),
		)
		const verdict = (url: string, on: string) => verdictOf(list, new Set(), url, on)
		const fwmrm = "https://adm.fwmrm.net/p/cnbc_live/videoadrenderer.swf"
		expect(verdict(fwmrm, "https://www.cnbc.com/video")).toBe("Excepted")
		expect(verdict(fwmrm, page)).toBe("Blocked")
		const roblox = "https://ads.roblox.com/v1/sponsored-pages?x=1"
		expect(verdict(roblox, "https://www.roblox.com/home")).toBe("Excepted")
		expect(verdict("https://ads.roblox.com/v1/other", "https://www.roblox.com/home")).toBe("Blocked")
		const ima = "https://imasdk.googleapis.com/js/sdkloader/ima3.js"
		expect(verdict(ima, "https://media.oadts.com/player")).toBe("Excepted")
		expect(verdict(ima, page)).toBe("Blocked")
		for (const host of ["ads.google.com", "ads.twitter.com", "ads.pinterest.com", "ads.taboola.com"])
			expect(verdict(`https://${host}/x.js`, page)).toBe("Blocked")
		expect(list.allowed.size).toBe(0)
		expect(list.exceptions).toHaveLength(3)
		expect(list.skipped).toBe(4)
	})

	it("skips a narrowed exception without sites that names no path, and keeps one that does", () => {
		const list = parseFilterList(
			[
				"||ads.example^",
				"||tracker.test^",
				"@@||ads.example/*$popup",
				"@@||ads.example^*$script",
				"@@||ads.example/$script",
				"@@*$script",
				"@@|http$image",
				"@@^$~third-party",
				"@@||ads.example/player/sdk.js$script",
			].join("\n"),
		)
		const verdict = (url: string) => verdictOf(list, new Set(), url, page)
		expect(verdict("https://ads.example/x.js")).toBe("Blocked")
		expect(verdict("https://tracker.test/p.js")).toBe("Blocked")
		expect(verdict("https://ads.example/player/sdk.js")).toBe("Excepted")
		expect(list.exceptions).toHaveLength(1)
		expect(list.skipped).toBe(6)
	})

	it("exempts a site's pages from everything, from hiding, or from hiding for every site", () => {
		const list = parseFilterList(
			[
				"||tracker.test^",
				"@@||player.example^$document",
				"@@||shop.example^$elemhide",
				"@@||blog.example^$generichide",
				"@@||mixed.example^$generichide,domain=other.example",
			].join("\n"),
		)
		expect(list.pageExceptions.get("player.example")).toEqual(new Set(["Document"]))
		expect(list.pageExceptions.get("shop.example")).toEqual(new Set(["Hiding"]))
		expect(list.pageExceptions.get("blog.example")).toEqual(new Set(["GenericHiding"]))
		expect(list.pageExceptions.has("mixed.example")).toBe(false)
		expect(verdictOf(list, new Set(), "https://tracker.test/p.js", "https://www.player.example/")).toBe(
			"Excepted",
		)
		expect(verdictOf(list, new Set(), "https://tracker.test/p.js", "https://shop.example/")).toBe(
			"Blocked",
		)
	})

	it("keeps a hiding or scriptlet rule for one engine to that engine", () => {
		const list = parseFilterList(
			[
				"!#if env_safari",
				"news.example##.safari-ad",
				"##.safari-everywhere",
				"safari-network.example",
				"!#else",
				"news.example##+js(set-constant, other, 1)",
				"!#endif",
				"!#if env_chromium",
				"news.example##.chromium-ad",
				"!#endif",
				"news.example##.both",
			].join("\n"),
		)
		expect(list.hiddenOn.get("webkit:news.example")).toEqual([".safari-ad"])
		expect(list.hiddenOn.get("webkit:*")).toEqual([".safari-everywhere"])
		expect(list.hiddenOn.get("chromium:news.example")).toEqual([".chromium-ad"])
		expect(list.hiddenOn.get("news.example")).toEqual([".both"])
		expect(list.scriptlets.get("chromium:news.example")).toEqual([["set-constant", "other", "1"]])
		// Network rules are read as Chromium reads them.
		expect(list.blocked.has("safari-network.example")).toBe(false)
	})

	it("takes no file name in a hosts file for a domain", () => {
		const list = parseFilterList(
			["_chartbeat.js", "0.0.0.0 ads.example widget.css", "pixel.example"].join("\n"),
		)
		expect([...list.blocked]).toEqual(["pixel.example"])
	})
})
