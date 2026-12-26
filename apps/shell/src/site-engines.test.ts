import { describe, expect, it } from "vitest"
import {
	alwaysInWebKit,
	alwaysSiteOf,
	askedSiteOf,
	frameSiteOf,
	bothEngines,
	defaultEngineOf,
	engineOf,
	isMixedSite,
	noSiteEngines,
	savedSiteEngines,
	SITE_CHOICES_LIMIT,
	type SiteEngineChoices,
	siteOf,
	toggledEngine,
	widevineOffer,
} from "./site-engines.ts"

/** The choices once the person moved the address's site, from choices all made by hand. */
const toggled = (choices: SiteEngineChoices, url: string) =>
	toggledEngine({ choices, asked: new Set() }, url).choices

describe("Site engines", () => {
	it.each([
		["https://example.com", "Chromium"],
		["https://www.netflix.com", "WebKit"],
		["https://tv.apple.com", "WebKit"],
		["https://apple.com", "Chromium"],
		["https://notnetflix.com", "Chromium"],
		["not a url", "Chromium"],
		["file:///Users/me/netflix.com", "Chromium"],
		// The services' players, not the domains other sites sign in through.
		["https://open.spotify.com/track/1", "WebKit"],
		["https://accounts.spotify.com/login", "Chromium"],
		["https://spotify.com", "Chromium"],
		["https://listen.tidal.com/", "WebKit"],
		["https://login.tidal.com/", "Chromium"],
		["https://www.deezer.com/en/", "WebKit"],
		["https://connect.deezer.com/oauth", "Chromium"],
		["https://www.crunchyroll.com/watch/1", "WebKit"],
		["https://www.hotstar.com/in", "WebKit"],
		["https://www.jiohotstar.com/", "WebKit"],
		["https://www.joyn.de/play", "WebKit"],
		["https://www.joyn.at/", "WebKit"],
		["https://joyn.ch/", "WebKit"],
		["https://www.rakuten.tv/uk", "WebKit"],
		["https://open.spotify.com.", "WebKit"],
		["https://v.qq.com/x/cover", "WebKit"],
		["https://www.skyshowtime.com/", "WebKit"],
		["https://www.nowtv.com/", "WebKit"],
		["https://www.wowtv.de/", "WebKit"],
		["https://www.showmax.com/", "WebKit"],
	] as const)("opens %s in %s by default", (url, engine) => {
		expect(defaultEngineOf(url)).toBe(engine)
	})

	it.each([
		["https://www.amazon.com/gp/video/detail/B0X/ref=x?autoplay=1", "WebKit"],
		["https://www.amazon.com/gp/video", "WebKit"],
		["https://www.amazon.co.uk/gp/video/storefront", "WebKit"],
		["https://music.amazon.com/albums/x", "WebKit"],
		["https://music.amazon.de/", "WebKit"],
		["https://www.amazon.com/", "Chromium"],
		["https://www.amazon.com/dp/B0X", "Chromium"],
		["https://www.amazon.com/gp/videogames", "Chromium"],
		["https://www.amazon.com/ap/signin?openid.return_to=x", "Chromium"],
		["https://www.amazon.dk/gp/video", "Chromium"],
		["https://www.amazon.com/GP/Video/detail/B0X", "WebKit"],
		// Amazon puts the language it is read in before the path.
		["https://www.amazon.de/-/en/gp/video/storefront?ref_=nav_cs_prime_video", "WebKit"],
		["https://www.amazon.de/-/en/gp/video/detail/B0X", "WebKit"],
		["https://www.amazon.com/-/zh_TW/gp/video", "WebKit"],
		["https://www.amazon.de/-/en/dp/B0X", "Chromium"],
		["https://www.amazon.de/-/en/gp/videogames", "Chromium"],
		["https://www.amazon.de/-/en", "Chromium"],
		["https://www.amazon.de/shop/-/en/gp/video", "Chromium"],
	] as const)("opens Amazon's %s in %s by its path", (url, engine) => {
		expect(defaultEngineOf(url)).toBe(engine)
	})

	it("keeps a choice for Prime Video apart from Amazon's shop", () => {
		expect(siteOf("https://www.amazon.com/gp/video/detail/1")).toBe("amazon.com/gp/video")
		expect(siteOf("https://www.amazon.com/dp/B0X")).toBe("amazon.com")
		expect(siteOf("https://www.amazon.com/-/es/gp/video/detail/1")).toBe("amazon.com/gp/video")
		const chromium = toggled(new Map(), "https://www.amazon.com/gp/video/detail/1")
		expect(engineOf(chromium, "https://www.amazon.com/-/es/gp/video", bothEngines)).toBe("Chromium")
		expect(engineOf(chromium, "https://www.amazon.com/gp/video", bothEngines)).toBe("Chromium")
		expect(engineOf(chromium, "https://www.amazon.co.uk/gp/video", bothEngines)).toBe("WebKit")
		const shop = toggled(new Map(), "https://www.amazon.com/dp/B0X")
		expect(engineOf(shop, "https://www.amazon.com/s?k=tv", bothEngines)).toBe("WebKit")
		expect(engineOf(shop, "https://www.amazon.com/gp/video", bothEngines)).toBe("WebKit")
	})

	it("keeps a choice for a single name or an address, and for no other address under it", () => {
		const local = toggled(new Map(), "http://localhost:8123/")
		expect(engineOf(local, "http://localhost:9000/page", bothEngines)).toBe("WebKit")
		const ip = toggled(new Map(), "http://127.0.0.1:8123/")
		expect(engineOf(ip, "http://127.0.0.1/", bothEngines)).toBe("WebKit")
		expect(engineOf(new Map([["0.0.1", "WebKit"]]), "http://127.0.0.1/", bothEngines)).toBe("Chromium")
		expect(engineOf(new Map([["com", "WebKit"]]), "https://example.com/", bothEngines)).toBe("Chromium")
	})

	it("keeps a choice under the listed entry the page falls under", () => {
		expect(siteOf("https://play.max.com/")).toBe("max.com")
		const max = toggled(new Map(), "https://play.max.com/")
		expect(engineOf(max, "https://www.max.com/", bothEngines)).toBe("Chromium")
		// Deezer's player is `www.deezer.com` alone: a choice for the rest of Deezer leaves it be.
		const deezer = toggled(toggled(new Map(), "https://deezer.com/"), "https://deezer.com/")
		expect(engineOf(deezer, "https://deezer.com/", bothEngines)).toBe("Chromium")
		expect(engineOf(deezer, "https://www.deezer.com/en/", bothEngines)).toBe("WebKit")
	})

	it("keeps a choice either way, and a listed site moved back to WebKit goes back to its default", () => {
		const webKit = toggled(new Map(), "https://example.com")
		expect(engineOf(webKit, "https://example.com", bothEngines)).toBe("WebKit")
		const back = toggled(webKit, "https://example.com")
		expect(engineOf(back, "https://example.com", bothEngines)).toBe("Chromium")
		// Taken back to Chromium, the site is kept there: its Widevine failing moves it no more.
		expect(back.get("example.com")).toBe("Chromium")
		const chromium = toggled(new Map(), "https://www.netflix.com")
		expect(engineOf(chromium, "https://www.netflix.com", bothEngines)).toBe("Chromium")
		expect(engineOf(chromium, "https://netflix.com", bothEngines)).toBe("Chromium")
		expect(engineOf(chromium, "http://netflix.com:8080", bothEngines)).toBe("Chromium")
		expect(toggled(chromium, "https://www.netflix.com").size).toBe(0)
		expect(toggled(new Map(), "about:blank").size).toBe(0)
	})

	it("opens a site whose rule names an engine the platform lacks in the engine it has", () => {
		const webKit = toggled(new Map(), "https://example.com")
		// A Chromium-only platform (Windows): a chosen WebKit site and a DRM site both open in Chromium.
		expect(engineOf(webKit, "https://example.com", ["Chromium"])).toBe("Chromium")
		expect(engineOf(new Map(), "https://www.netflix.com", ["Chromium"])).toBe("Chromium")
		// A WebKit-only platform: every site opens in WebKit, whatever its rule says.
		const chromium = toggled(new Map(), "https://www.netflix.com")
		expect(engineOf(chromium, "https://www.netflix.com", ["WebKit"])).toBe("WebKit")
		expect(engineOf(new Map(), "https://example.com", ["WebKit"])).toBe("WebKit")
	})

	it("reads back what it writes and starts empty from anything else", () => {
		const engines = alwaysInWebKit(
			toggledEngine(noSiteEngines, "https://example.com"),
			"https://films.example/",
		)
		expect(savedSiteEngines.read(savedSiteEngines.write(engines))).toEqual(engines)
		// A file from before Always was told apart: every choice in it was made by hand.
		expect(savedSiteEngines.read('{"sites":{"a.com":"WebKit"}}')).toEqual({
			choices: new Map([["a.com", "WebKit"]]),
			asked: new Set(),
		})
		expect(savedSiteEngines.read(undefined).choices.size).toBe(0)
		expect(savedSiteEngines.read('{"sites":{"https://a.com":"Gecko"}}').choices.size).toBe(0)
		expect(savedSiteEngines.readable("{")).toBe("Unreadable")
	})
})

describe("Widevine that fails", () => {
	const kept = toggled(toggled(new Map(), "https://kept.example"), "https://kept.example")
	const chosen = toggled(new Map(), "https://chosen.example")

	const keptSubdomain = new Map([["soundcloud.com", "Chromium" as const]])

	it.each([
		["a site with no choice", new Map(), "https://soundcloud.com/a/b", false, "Always"],
		["a subdomain's page", new Map(), "https://www.soundcloud.com/a", false, "Always"],
		// The Private profile keeps nothing, so it is offered the page this time only.
		["the Private profile", new Map(), "https://soundcloud.com/a", true, "Once"],
		["a site the person took back to Chromium", kept, "https://kept.example/film", false, "None"],
		["a subdomain of a site kept in Chromium", keptSubdomain, "https://m.soundcloud.com/", false, "None"],
		// A page that came to a WebKit site in Chromium (a link, a redirect, a tab open before it moved).
		["a site the person already moved", chosen, "https://chosen.example/film", false, "Once"],
		["a listed service", new Map(), "https://www.netflix.com/watch/1", false, "Once"],
		["Prime Video under Amazon", new Map(), "https://www.amazon.com/gp/video/x", false, "Once"],
		["Amazon's shop", new Map(), "https://www.amazon.com/dp/B0X", false, "Always"],
		["YouTube, a mixed site", new Map(), "https://www.youtube.com/watch?v=1", false, "Once"],
		["YouTube Music, which is not mixed", new Map(), "https://music.youtube.com/", false, "Always"],
		[
			"Fandango at Home, a mixed site",
			new Map(),
			"https://athome.fandango.com/content/browse/play/1",
			false,
			"Once",
		],
		["Fandango's ticket shop", new Map(), "https://www.fandango.com/", false, "Always"],
		["a page that is no web page", new Map(), "file:///film.html", false, "None"],
	] as const)("%s: %s", (_name, choices, url, inPrivate, offer) => {
		expect(widevineOffer(choices, url, { private: inPrivate })).toBe(offer)
	})

	it("keeps Always for the registrable domain, every page of it", () => {
		expect(alwaysSiteOf("https://player.films.co.uk/watch")).toBe("films.co.uk")
		expect(alwaysSiteOf("https://www.amazon.com/gp/video/x")).toBe("amazon.com/gp/video")
		const moved = alwaysInWebKit(noSiteEngines, "https://m.www.soundcloud.com/a/b").choices
		expect([...moved.keys()]).toEqual(["soundcloud.com"])
		expect(engineOf(moved, "https://soundcloud.com/", bothEngines)).toBe("WebKit")
		expect(engineOf(moved, "https://api.soundcloud.com/", bothEngines)).toBe("WebKit")
		expect(engineOf(moved, "https://example.com/", bothEngines)).toBe("Chromium")
		// Taken back from Site Controls, it stays in Chromium and asks no more.
		const back = toggled(moved, "https://soundcloud.com/")
		expect(engineOf(back, "https://soundcloud.com/", bothEngines)).toBe("Chromium")
		expect(widevineOffer(back, "https://soundcloud.com/", { private: false })).toBe("None")
	})

	it("keeps Always for one host under shared hosting or a country domain it cannot tell apart", () => {
		for (const [url, site] of [
			["https://alice.github.io/films/", "alice.github.io"],
			["https://shop.myshopify.com/", "shop.myshopify.com"],
			["https://films.pages.dev/", "films.pages.dev"],
			["https://bucket.s3.amazonaws.com/x", "bucket.s3.amazonaws.com"],
			["https://www.school.sch.uk/", "school.sch.uk"],
			["https://player.films.de/", "player.films.de"],
			["https://www.films.de/", "films.de"],
			["https://player.films.co.uk/", "films.co.uk"],
			["https://player.films.com/", "films.com"],
			["https://example.com./watch", "example.com"],
			["https://player.example.com./", "example.com"],
			["http://127.0.0.1:8123/", "127.0.0.1"],
			["http://localhost/", "localhost"],
			["file:///film.html", ""],
		] as const)
			expect(askedSiteOf(url), url).toBe(site)
		// Shared hosting under a country's domain, and the shared domains themselves, never kept.
		expect(askedSiteOf("https://alice.blogspot.co.uk/")).toBe("alice.blogspot.co.uk")
		expect(askedSiteOf("https://alice.blogspot.com.au/")).toBe("alice.blogspot.com.au")
		for (const bare of [
			"https://github.io/",
			"https://www.myshopify.com/",
			"https://blogspot.co.uk/",
			"https://blogspot.de/",
		]) {
			expect(alwaysInWebKit(noSiteEngines, bare), bare).toBe(noSiteEngines)
			expect(widevineOffer(new Map(), bare, { private: false }), bare).toBe("Once")
		}
		const alice = alwaysInWebKit(noSiteEngines, "https://alice.github.io/").choices
		expect(engineOf(alice, "https://alice.github.io/films/", bothEngines)).toBe("WebKit")
		expect(engineOf(alice, "https://bob.github.io/", bothEngines)).toBe("Chromium")
		expect(alwaysSiteOf("https://example.com./")).toBe("example.com")
	})

	it("takes a frame of a site's other host for the site's own, and a shared-hosting neighbour's for another's", () => {
		for (const [url, site] of [
			["https://player.zdf.de/embed", "zdf.de"],
			["https://www.zdf.de/", "zdf.de"],
			["https://player.films.co.uk/", "films.co.uk"],
			["https://alice.github.io/", "alice.github.io"],
			["https://bob.github.io/", "bob.github.io"],
			["https://alice.blogspot.co.uk/", "alice.blogspot.co.uk"],
			["https://shop.myshopify.com/", "shop.myshopify.com"],
			["http://127.0.0.1:8123/", "127.0.0.1"],
			["http://localhost/", "localhost"],
			["about:blank", ""],
		] as const)
			expect(frameSiteOf(url), url).toBe(site)
	})

	it("keeps a new Always when every choice was made by hand", () => {
		let byHand = noSiteEngines
		for (let site = 0; site < SITE_CHOICES_LIMIT; site++)
			byHand = toggledEngine(byHand, `https://hand${site}.example/`)
		const kept = alwaysInWebKit(byHand, "https://films.example/")
		expect(kept.choices.size).toBe(SITE_CHOICES_LIMIT)
		expect(kept.choices.get("films.example")).toBe("WebKit")
		expect(kept.asked.has("films.example")).toBe(true)
		expect(kept.choices.has("hand0.example")).toBe(false)
		expect(widevineOffer(kept.choices, "https://films.example/", { private: false })).toBe("Once")
	})

	it("keeps at most so many choices, those Always kept going before those made by hand", () => {
		let engines = toggledEngine(noSiteEngines, "https://chosen.example/")
		// One past the limit, with the choice made by hand.
		for (let site = 0; site < SITE_CHOICES_LIMIT; site++)
			engines = alwaysInWebKit(engines, `https://site${site}.example/`)
		expect(engines.choices.size).toBe(SITE_CHOICES_LIMIT)
		expect(engines.choices.get("chosen.example")).toBe("WebKit")
		expect(engines.choices.has("site0.example")).toBe(false)
		expect(engines.asked.has("site0.example")).toBe(false)
		expect(engines.choices.get(`site${SITE_CHOICES_LIMIT - 1}.example`)).toBe("WebKit")
		// Moving a site by hand keeps the cap, and makes the choice the person's.
		engines = toggledEngine(engines, "https://site1.example/")
		expect(engines.asked.has("site1.example")).toBe(false)
		engines = toggledEngine(engines, "https://another.example/")
		expect(engines.choices.size).toBe(SITE_CHOICES_LIMIT)
		expect(engines.choices.get("another.example")).toBe("WebKit")
		expect(engines.choices.get("site1.example")).toBe("Chromium")
		expect(engines.choices.has("site2.example")).toBe(false)
		// With only choices made by hand, the oldest goes.
		let byHand = noSiteEngines
		for (let site = 0; site <= SITE_CHOICES_LIMIT; site++)
			byHand = toggledEngine(byHand, `https://hand${site}.example/`)
		expect(byHand.choices.size).toBe(SITE_CHOICES_LIMIT)
		expect(byHand.choices.has("hand0.example")).toBe(false)
	})

	it("knows the mixed sites", () => {
		expect(isMixedSite("https://m.youtube.com/watch?v=1")).toBe(true)
		expect(isMixedSite("https://music.youtube.com/")).toBe(false)
		expect(isMixedSite("https://notyoutube.com/")).toBe(false)
	})
})
