import type { BrowserState, TabId } from "@bark/protocol"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

type Browser = Parameters<Parameters<typeof withBrowserPlay>[0]>[1]
type Memory = Parameters<Parameters<typeof withBrowserPlay>[0]>[0]["chromium"]

const SHOP = "https://www.amazon.de/"
const STOREFRONT = "https://www.amazon.de/-/en/gp/video/storefront"
const FILM = "https://www.amazon.de/gp/video/detail/B0X"
const SIGN_UP = "https://www.amazon.de/gp/video/signup?benefitId=hbo"

const engineOf = (state: BrowserState) => state.engineTrial?.current
const urlOf = (browser: Browser, tab: TabId) => browser.state().tabs.find((each) => each.id === tab)?.url

const opened = (browser: Browser, url: string, select = true) =>
	Effect.gen(function* () {
		const tab = browser.openTab(url, select, "Today")
		yield* publishUntil(`${url}'s page`, () => browser.contentsOf(tab)?.url() === url)
		return tab
	})

/** The tab's page goes to `url` by itself, as a link pressed in it or a server's redirect takes it. */
const goes = (
	browser: Browser,
	engine: Memory,
	tab: TabId,
	url: string,
	how: { readonly post?: boolean; readonly inPage?: boolean } = {},
) =>
	Effect.gen(function* () {
		const page = browser.contentsOf(tab)
		if (page === undefined) throw new Error("The tab has no page")
		if (how.inPage === true) engine.emit({ _tag: "InPage", id: page.id, url, entry: "Push" })
		else {
			engine.emit({ _tag: "Start", id: page.id })
			engine.emit({ _tag: "Commit", id: page.id, url, entry: "Push", post: how.post })
			engine.emit({ _tag: "Finish", id: page.id })
		}
		yield* publishUntil(`the tab at ${url}`, () => urlOf(browser, tab) === url)
	})

const inWebKit = (browser: Browser) =>
	publishUntil("the page in WebKit", () => engineOf(browser.state()) === "WebKit")

/** Still in Chromium, once a move would have been made. */
const staysInChromium = (browser: Browser) =>
	Effect.gen(function* () {
		for (let look = 0; look < 5; look++) yield* publish
		expect(engineOf(browser.state())).toBe("Chromium")
	})

it("takes a tab to WebKit as a link in Amazon's shop leads to Prime Video, with its way back", () =>
	withBrowserPlay(
		({ chromium, memory }, browser) =>
			Effect.gen(function* () {
				const tab = yield* opened(browser, SHOP)
				expect(engineOf(browser.state())).toBe("Chromium")
				yield* goes(browser, chromium, tab, STOREFRONT)
				yield* inWebKit(browser)
				expect(urlOf(browser, tab)).toBe(STOREFRONT)
				expect(
					browser
						.contentsOf(tab)
						?.history()
						.entries.map(({ url }) => url),
				).toEqual([SHOP, STOREFRONT])
				// From there on the tab is WebKit's: a sign-up and the film after it stay where they are.
				const page = browser.contentsOf(tab)?.id
				yield* goes(browser, memory, tab, SIGN_UP)
				yield* goes(browser, memory, tab, FILM)
				expect(engineOf(browser.state())).toBe("WebKit")
				expect(browser.contentsOf(tab)?.id).toBe(page)
			}),
		"Hybrid",
	))

it("takes a tab in the background to WebKit, and leaves the tab on screen where it is", () =>
	withBrowserPlay(
		({ chromium }, browser) =>
			Effect.gen(function* () {
				const front = yield* opened(browser, "https://news.example/")
				const behind = yield* opened(browser, "https://short.example/film", false)
				yield* goes(browser, chromium, behind, "https://www.netflix.com/title/1")
				yield* publish
				expect(browser.state().activeTabId).toBe(front)
				expect(engineOf(browser.state())).toBe("Chromium")
				browser.run({ _tag: "SelectTab", id: behind })
				yield* inWebKit(browser)
				expect(urlOf(browser, behind)).toBe("https://www.netflix.com/title/1")
			}),
		"Hybrid",
	))

it("lets a sign-up or a form's answer finish in Chromium, then takes the tab to WebKit", () =>
	withBrowserPlay(
		({ chromium }, browser) =>
			Effect.gen(function* () {
				const tab = yield* opened(browser, SHOP)
				yield* goes(browser, chromium, tab, SIGN_UP)
				yield* staysInChromium(browser)
				// What a form was answered with is not loaded again.
				yield* goes(browser, chromium, tab, STOREFRONT, { post: true })
				yield* staysInChromium(browser)
				yield* goes(browser, chromium, tab, FILM)
				yield* inWebKit(browser)
				expect(urlOf(browser, tab)).toBe(FILM)

				// A sign-in that ends without a new document.
				const disney = yield* opened(browser, "https://news.example/")
				yield* goes(browser, chromium, disney, "https://www.disneyplus.com/login")
				yield* staysInChromium(browser)
				yield* goes(browser, chromium, disney, "https://www.disneyplus.com/login/password", {
					inPage: true,
				})
				yield* staysInChromium(browser)
				yield* goes(browser, chromium, disney, "https://www.disneyplus.com/home", { inPage: true })
				yield* inWebKit(browser)
				expect(urlOf(browser, disney)).toBe("https://www.disneyplus.com/home")
			}),
		"Hybrid",
	))

it("leaves a tab the person put in Chromium, and a service they keep there", () =>
	withBrowserPlay(
		({ chromium }, browser) =>
			Effect.gen(function* () {
				const tab = yield* opened(browser, FILM)
				expect(engineOf(browser.state())).toBe("WebKit")
				browser.runUserAction("OpenInOtherEngine", "Ui")
				yield* publishUntil("the film in Chromium", () => engineOf(browser.state()) === "Chromium")
				yield* staysInChromium(browser)
				yield* goes(browser, chromium, tab, STOREFRONT)
				yield* staysInChromium(browser)
				// Another service is another matter.
				yield* goes(browser, chromium, tab, "https://www.netflix.com/title/1")
				yield* inWebKit(browser)
			}),
		"Hybrid",
	).then(() =>
		withBrowserPlay(
			({ chromium }, browser) =>
				Effect.gen(function* () {
					const netflix = yield* opened(browser, "https://www.netflix.com/title/1")
					browser.runUserAction("ToggleSiteEngine", "Ui")
					yield* publishUntil("Netflix in Chromium", () => engineOf(browser.state()) === "Chromium")
					yield* goes(browser, chromium, netflix, "https://news.example/")
					yield* goes(browser, chromium, netflix, "https://www.netflix.com/title/2")
					yield* staysInChromium(browser)
				}),
			"Hybrid",
		),
	))

it("leaves a tab an agent drives, whose page would go from under it", () =>
	withBrowserPlay(
		({ chromium }, browser) =>
			Effect.gen(function* () {
				const tab = yield* opened(browser, SHOP)
				browser.setAgent({ clients: 1, driving: [tab] })
				yield* goes(browser, chromium, tab, STOREFRONT)
				yield* staysInChromium(browser)
				browser.setAgent({ clients: 0, driving: [] })
				yield* goes(browser, chromium, tab, FILM)
				yield* inWebKit(browser)
			}),
		"Hybrid",
	))
