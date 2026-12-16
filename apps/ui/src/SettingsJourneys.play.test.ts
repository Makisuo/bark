import { DEFAULT_PROFILE_ID, DEFAULT_THEME_ID } from "@bark/protocol"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect, Layer, Option } from "effect"
import { BlockingLists } from "../../shell/src/blocking/content-blocking.ts"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { SearchSuggest } from "../../shell/src/search-suggest.ts"
import { MENU_EXIT_MS, PALETTE_EXIT_MS } from "./overlay-exit.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"
import { mountOverlay, runPlay } from "./test-play.ts"
import { testBrowser } from "./test-shell.ts"

const button = (name: string) => HtmlLocator.role("button", { name })
const tab = (name: string) => HtmlLocator.role("tab", { name })
const radio = (name: string) => HtmlLocator.role("radio", { name })
const toggle = (name: string) => HtmlLocator.role("switch", { name })
const item = (name: string) => HtmlLocator.role("menuitem", { name })
const field = (name: string) => Locator.attr("aria-label", name)
const address = HtmlLocator.role("combobox", { name: "Search or enter URL" })

it("protects the default profile and restores it only after confirming deletion of the active profile", () => {
	const questions: unknown[] = []
	return withBrowserPlay(
		({ play, app }, browser) =>
			Effect.gen(function* () {
				const initial = browser.state()
				browser.runUserAction("NewProfile", "Ui")
				yield* publishUntil("second profile", () => browser.state().profiles.length === 2)
				const target = browser.state().profiles.find((p) => p.id !== initial.activeProfileId)!
				const original = initial.profiles[0]!
				browser.runUserAction("ShowSettings", "Ui")
				yield* publish
				yield* play.click(tab("Profiles"))
				const remove = item("Delete Profile…")
				yield* play.click(button("More for " + original.name))
				yield* publish
				yield* play.expect(remove).toBeDisabled()
				yield* play.keydown("document", "Escape")
				yield* publish
				yield* TestClock.adjust(MENU_EXIT_MS)
				const request = Effect.gen(function* () {
					yield* play.click(button("More for " + target.name))
					yield* publish
					yield* play.click(remove)
					yield* publish
					yield* TestClock.adjust(MENU_EXIT_MS)
				})
				yield* request
				expect(questions).toMatchObject([
					{
						message: `Delete “${target.name}”?`,
						buttons: ["Delete Profile", "Cancel"],
						defaultButton: 1,
						cancelButton: 1,
					},
				])
				yield* play.expect(field("Name of " + target.name)).toExist()
				expect(browser.state().activeProfileId).toBe(target.id)
				yield* request
				yield* publishUntil("profile retirement", () => browser.state().profiles.length === 1)
				expect(questions).toHaveLength(2)
				expect(browser.state()).toMatchObject({
					activeProfileId: original.id,
					activeTabId: initial.activeTabId,
				})
				yield* app.expect(Locator.text(original.name)).toExist()
			}),
		"Memory",
		{
			afterRestart: ({ app }, browser) =>
				Effect.gen(function* () {
					expect(browser.state().profiles.map((p) => p.id)).toEqual([DEFAULT_PROFILE_ID])
					expect(browser.state().activeProfileId).toBe(DEFAULT_PROFILE_ID)
					yield* app.expect(Locator.text("Personal")).toExist()
				}),
			desktop: {
				drawsMenus: true,
				ask: (_, box) =>
					Effect.sync(() => {
						questions.push(box)

						return questions.length === 1 ? 1 : 0
					}),
			},
		},
	)
})

it("closes Private from its menu and leaves the public tabs intact", () =>
	withBrowserPlay(
		({ play }, browser) =>
			Effect.gen(function* () {
				const initial = browser.state()
				browser.runUserAction("NewPrivateProfile", "Ui")
				yield* publishUntil("private profile", () => browser.state().profiles.some((p) => p.private))
				const secret = browser.openTab("https://private.example/", true, "Today")
				browser.runUserAction("ShowSettings", "Ui")
				yield* publish
				yield* play.click(tab("Profiles"))
				const name = field("Name of Private")
				yield* play.expect(name).toHaveValue("Private")
				expect(Locator.get(play.root.container, name).props.readOnly).toBe(true)
				yield* play.click(button("More for Private"))
				yield* publish
				yield* play.expect(item("Delete Profile…")).toBeAbsent()
				yield* play.click(item("Close Private Profile"))
				yield* publishUntil("private profile closure", () => browser.state().profiles.length === 1)
				expect(browser.state().activeProfileId).toBe(initial.activeProfileId)
				expect(browser.state().tabs.map((t) => t.id)).toEqual(initial.tabs.map((t) => t.id))
				expect(browser.state().closedTabs).toBe(initial.closedTabs)
				browser.runUserAction("NewPrivateProfile", "Ui")
				yield* publishUntil("new private session", () =>
					browser.state().profiles.some((p) => p.private),
				)
				expect(
					browser.state().tabs.some((t) => t.id === secret || t.url === "https://private.example/"),
				).toBe(false)
			}),
		"Memory",
		{ desktop: { drawsMenus: true } },
	))

it("returns both profiles to Bark when their shared custom theme is deleted", () =>
	withBrowserPlay(({ play }, browser) =>
		Effect.gen(function* () {
			browser.runUserAction("ShowSettings", "Ui")
			yield* publish
			yield* play.click(tab("Appearance"))
			yield* play.click(radio("Dark"))
			yield* publish
			const edited = browser.state()
			const custom = edited.themes.find((t) => t.id === edited.themeId)!
			expect(custom.origin).toBe("Custom")
			browser.runUserAction("NewProfile", "Ui")
			yield* publishUntil("second profile", () => browser.state().profiles.length === 2)
			browser.runUserAction("ShowSettings", "Ui")
			yield* publish
			yield* play.click(tab("Appearance"))
			yield* play.click(button(custom.name))
			yield* publish
			expect(browser.state().profiles.map((p) => p.themeId)).toEqual([custom.id, custom.id])
			yield* play.click(button("Delete " + custom.name))
			yield* publish
			yield* play.expect(button(custom.name)).toBeAbsent()
			yield* play.expect(button("Bark")).toHaveAttribute("aria-pressed", "true")
			expect(browser.state().profiles.map((p) => p.themeId)).toEqual([
				DEFAULT_THEME_ID,
				DEFAULT_THEME_ID,
			])
			yield* play.click(tab("Profiles"))
			yield* play.click(button("Switch"))
			yield* publish
			expect(browser.state().themeId).toBe(DEFAULT_THEME_ID)
			yield* play.click(tab("Appearance"))
			yield* play.expect(button("Bark")).toHaveAttribute("aria-pressed", "true")
		}),
	))

it("moves the address bar and keeps Memory Saver and quit preferences after reopening Settings", () =>
	withBrowserPlay(
		({ app, play }, browser) =>
			Effect.gen(function* () {
				browser.runUserAction("ShowSettings", "Ui")
				yield* publish
				const top = Locator.attr("class", "top-bar")
				yield* play.click(radio("Sidebar"))
				yield* publish
				yield* app.expect(top).toBeAbsent()
				yield* play.click(radio("Top"))
				yield* publish
				yield* app.expect(top).toExist()
				yield* play.click(radio("Maximum"))
				yield* play.click(toggle("Ask before quitting"))
				yield* publish
				expect(browser.state()).toMatchObject({
					addressBar: "TopBar",
					memorySaver: "Maximum",
					confirmQuit: false,
				})
				yield* play.keydown("document", "Escape")
				yield* publish
				yield* TestClock.adjust(PALETTE_EXIT_MS)
				browser.runUserAction("ShowSettings", "Ui")
				yield* publish
				yield* play.expect(radio("Top")).toHaveAttribute("aria-checked", "true")
				yield* play.expect(radio("Maximum")).toHaveAttribute("aria-checked", "true")
				yield* play.expect(toggle("Ask before quitting")).toHaveAttribute("aria-checked", "false")
			}),
		"Memory",
		{ desktop: { quits: { asked: () => true, answered: () => {} } } },
	))

it("can hide and restore drawn window buttons but leaves system controls alone", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			const settings = { ...testBrowser, overlay: { _tag: "Settings", section: "General" } } as const
			const buttons = toggle("Show window buttons")
			yield* shell.state(settings)
			yield* play.expect(buttons).toBeAbsent()
			yield* shell.state({ ...settings, windowButtons: "Windows" })
			yield* play.expect(buttons).toHaveAttribute("aria-checked", "true")
			yield* play.click(buttons)
			yield* shell.state({ ...settings, windowButtons: "Hidden" })
			yield* play.expect(buttons).toHaveAttribute("aria-checked", "false")
			yield* play.click(buttons)
			expect(shell.sent).toEqual([
				{ _tag: "SetWindowButtonsShown", shown: false },
				{ _tag: "SetWindowButtonsShown", shown: true },
			])
		}),
	))

it("darkens sites in Dark appearance from Settings, where the engine can draw a site dark", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			const settings = { ...testBrowser, overlay: { _tag: "Settings", section: "Appearance" } } as const
			const darken = toggle("Darken sites in Dark appearance")
			yield* shell.state(settings)
			yield* play.expect(darken).toHaveAttribute("aria-checked", "true")
			yield* play.click(darken)
			yield* shell.state({ ...settings, darkenInDarkAppearance: false })
			yield* play.expect(darken).toHaveAttribute("aria-checked", "false")
			yield* play.click(darken)
			expect(shell.sent).toEqual([
				{ _tag: "SetDarkenInDarkAppearance", enabled: false },
				{ _tag: "SetDarkenInDarkAppearance", enabled: true },
			])
			// WebKit alone draws no site dark.
			yield* shell.state({ ...settings, unsupported: ["AutoDarkMode"] })
			yield* play.expect(darken).toBeAbsent()
		}),
	))

it("keeps Darken sites in Dark appearance off in the browser once it is turned off", () =>
	withBrowserPlay(
		({ play }, browser) =>
			Effect.gen(function* () {
				browser.runUserAction("ShowSettings", "Ui")
				yield* publish
				yield* play.click(tab("Appearance"))
				const darken = toggle("Darken sites in Dark appearance")
				yield* play.expect(darken).toHaveAttribute("aria-checked", "true")
				yield* play.click(darken)
				yield* publish
				expect(browser.state().darkenInDarkAppearance).toBe(false)
				yield* play.expect(darken).toHaveAttribute("aria-checked", "false")
			}),
		"Memory",
		{ features: ["AutoDarkMode"] },
	))

it("uses the saved custom engine for an encoded palette search", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			browser.runUserAction("ShowSettings", "Ui")
			yield* publish
			yield* play.fire(field("Search engine"), "change", { value: "Custom" })
			const template = "https://search.example/find?q=%s"
			yield* play.type(field("Custom search address"), template)
			yield* play.click(button("Save"))
			yield* publish
			expect(browser.state().searchEngine).toEqual({ _tag: "Custom", template })
			yield* play.expect(button("Saved")).toBeDisabled()
			yield* play.keydown("document", "Escape")
			yield* publish
			yield* TestClock.adjust(PALETTE_EXIT_MS)
			yield* app.click(button("New Tab"))
			yield* publish
			yield* play.type(address, "tea & coffee")
			yield* play.keydown(address, "Enter")
			yield* publish
			const state = browser.state()
			expect(state.tabs.find((t) => t.id === state.activeTabId)?.url).toBe(
				"https://search.example/find?q=tea%20%26%20coffee",
			)
			expect(state.overlay).toBeNull()
		}),
	))

it("adds a keyword in Settings that searches its site from the palette, and keeps it after a restart", () =>
	withBrowserPlay(
		({ app, play }, browser) =>
			Effect.gen(function* () {
				browser.runUserAction("ShowSettings", "Ui")
				yield* publish
				yield* play.type(field("Keyword"), "bug")
				yield* play.type(field("Keyword name"), "Bugs")
				// Words typed after the host would make it another site: not kept.
				yield* play.type(field("Keyword address"), "https://bugs.example%s")
				yield* play.expect(button("Add")).toBeDisabled()
				yield* play.keydown(field("Keyword address"), "Enter")
				yield* publish
				expect(browser.state().siteSearches).toEqual([])
				yield* play.type(field("Keyword address"), "https://bugs.example/?q=%s")
				yield* play.click(button("Add"))
				yield* publish
				expect(browser.state().siteSearches).toEqual([
					{ name: "Bugs", keyword: "bug", template: "https://bugs.example/?q=%s", color: null },
				])
				yield* play.expect(button("Remove bug")).toExist()
				yield* play.keydown("document", "Escape")
				yield* publish
				yield* TestClock.adjust(PALETTE_EXIT_MS)
				yield* app.click(button("New Tab"))
				yield* publish
				yield* play.type(address, "bug")
				yield* play.keydown(address, "Tab")
				yield* play.expect(Locator.attr("aria-label", "Searching Bugs")).toExist()
				yield* play.type(address, "a/b crash")
				yield* play.keydown(address, "Enter")
				yield* publish
				const state = browser.state()
				expect(state.tabs.find((t) => t.id === state.activeTabId)?.url).toBe(
					"https://bugs.example/?q=a%2Fb%20crash",
				)
			}),
		"Memory",
		{
			afterRestart: (_, browser) =>
				Effect.sync(() => {
					expect(browser.state().siteSearches.map(({ keyword }) => keyword)).toEqual(["bug"])
				}),
		},
	))

it("shows the engine's suggestions once they are turned on from the palette, and keeps them on", () =>
	withBrowserPlay(
		({ app, play }, browser) =>
			Effect.gen(function* () {
				yield* app.click(button("New Tab"))
				yield* publish
				yield* play.type(address, "green tea")
				yield* play.click(Locator.text("Show suggestions from Google"))
				yield* publishUntil("suggestions on", () => browser.state().searchSuggestions === "On")
				// The palette sees them on and asks once typing settles; the shell's answer comes on a channel
				// of its own.
				yield* publish
				yield* TestClock.adjust("200 millis")
				yield* publish
				yield* publish
				yield* play.expect(Locator.text("green tea latte")).toExist()
				yield* play.click(Locator.text("green tea latte"))
				yield* publish
				const state = browser.state()
				expect(state.tabs.find((t) => t.id === state.activeTabId)?.url).toBe(
					"https://www.google.com/search?q=green%20tea%20latte",
				)
			}),
		"Memory",
		{
			services: { searchSuggest: SearchSuggest.answering({ "green tea": ["green tea latte"] }) },
			afterRestart: (_, browser) =>
				Effect.sync(() => {
					expect(browser.state().searchSuggestions).toBe("On")
				}),
		},
	))

it("clears recent history before all time, preserving unchecked downloads and another profile's history", () =>
	withBrowserPlay(
		({ play, memory }, browser) =>
			Effect.gen(function* () {
				const visit = (site: string) =>
					Effect.gen(function* () {
						const id = browser.openTab("https://" + site + ".example/", true, "Today")
						yield* publish
						browser.run({ _tag: "CloseTab", id })
						yield* publish
					})
				browser.runUserAction("NewProfile", "Ui")
				yield* publishUntil("second profile", () => browser.state().profiles.length === 2)
				const other = browser.state().activeProfileId
				yield* visit("work-journey")
				browser.run({ _tag: "SelectProfile", id: DEFAULT_PROFILE_ID })
				yield* publish
				yield* visit("recent-journey")
				const current = browser.openTab("https://start.example/", true, "Today")
				yield* publish
				const page = browser.contentsOf(current)!
				yield* page.loadAndWait("https://next.example/")
				yield* publish
				expect(page.canGoBack()).toBe(true)
				const closed = browser.state().closedTabs
				expect(closed).toBeGreaterThan(0)
				const id = memory.downloads.start({
					profile: browser.session().profile,
					url: "https://files.example/notes.txt",
				})
				expect(memory.downloads.arrive(id)).toBe(true)
				yield* publishUntil(
					"the completed download",
					() => browser.state().downloads[0]?.state === "Completed",
				)
				const files = browser.state().downloads
				expect(files).toHaveLength(1)
				const search = Effect.gen(function* () {
					if (browser.state().overlay?._tag !== "Palette") browser.runUserAction("NewTab", "Ui")
					yield* publish
					yield* play.type(address, "journey")
				})
				const result = (site: string) =>
					HtmlLocator.role("option", { name: new RegExp(site + "-journey") })
				yield* search
				yield* play.expect(result("old")).toExist()
				yield* play.expect(result("recent")).toExist()
				const clear = (range: string) =>
					Effect.gen(function* () {
						browser.runUserAction("ShowSettings", "Ui")
						yield* publish
						yield* play.click(tab("Privacy"))
						yield* play.click(radio(range))
						yield* play.expect(toggle("Downloads list")).toHaveAttribute("aria-checked", "false")
						yield* play.click(button("Clear browsing data…"))
						yield* play.click(button("Clear"))
						yield* publish
						yield* play.expect(Locator.text("Cleared")).toExist()
						yield* search
					})
				yield* clear("Last Hour")
				yield* play.expect(result("old")).toExist()
				yield* play.expect(result("recent")).toBeAbsent()
				expect(browser.state().closedTabs).toBe(closed)
				expect(page.canGoBack()).toBe(true)
				yield* clear("All Time")
				yield* play.expect(Locator.text("History")).toBeAbsent()
				yield* play.expect(result("old")).toBeAbsent()
				expect(browser.state().closedTabs).toBe(0)
				expect(page.canGoBack()).toBe(false)
				expect(browser.state().downloads).toEqual(files)
				browser.run({ _tag: "SelectProfile", id: other })
				yield* publish
				yield* search
				yield* play.expect(result("work")).toExist()
			}),
		"Memory",
		{
			// TestClock starts at the epoch. Seed the older visit without replaying an hour of browser timers.
			history: [
				{
					url: "https://old-journey.example/",
					title: "old-journey.example",
					favicon: null,
					lastVisit: -61 * 60_000,
				},
			],
			afterRestart: ({ play }, browser) =>
				Effect.gen(function* () {
					expect(browser.state().activeProfileId).not.toBe(DEFAULT_PROFILE_ID)
					browser.runUserAction("NewTab", "Ui")
					yield* publish
					yield* play.type(address, "journey")
					yield* play.expect(HtmlLocator.role("option", { name: /work-journey/ })).toExist()
					browser.selectProfileAt(0)
					yield* publish
					expect(browser.state().activeProfileId).toBe(DEFAULT_PROFILE_ID)
					if (browser.state().overlay?._tag !== "Palette") browser.runUserAction("NewTab", "Ui")
					yield* publish
					yield* play.type(address, "journey")
					yield* play
						.expect(HtmlLocator.role("option", { name: /(recent|old)-journey/ }))
						.toBeAbsent()
					expect(browser.state().closedTabs).toBe(0)
				}),
		},
	))

it("turns ad and tracker blocking off and on and downloads an optional list from Privacy settings", () => {
	const fetched: Array<string> = []
	return withBrowserPlay(
		({ play }, browser) =>
			Effect.gen(function* () {
				browser.runUserAction("ShowSettings", "Ui")
				yield* publish
				yield* play.click(tab("Privacy"))
				const main = toggle("Block ads and trackers")
				yield* play.expect(main).toHaveAttribute("aria-checked", "true")
				expect(browser.state().contentBlocking.rules).toBeGreaterThan(20_000)
				yield* play.expect(button("Update Now")).toBeDisabled()

				yield* play.click(main)
				yield* publishUntil("blocking off", () => !browser.state().contentBlocking.enabled)
				yield* publish
				yield* play.expect(main).toHaveAttribute("aria-checked", "false")
				yield* play.expect(toggle("EasyPrivacy")).toBeAbsent()

				yield* play.click(main)
				yield* publishUntil("blocking on", () => browser.state().contentBlocking.enabled)
				yield* publish
				yield* play.click(toggle("EasyPrivacy"))
				yield* publishUntil(
					"the list",
					() =>
						!browser.state().contentBlocking.updating &&
						browser.state().contentBlocking.rules > 22_000 &&
						browser
							.state()
							.contentBlocking.subscriptions.find((each) => each.id === "easyprivacy")
							?.rules === 2,
				)
				yield* publish
				yield* play.expect(toggle("EasyPrivacy")).toHaveAttribute("aria-checked", "true")
				yield* play.expect(Locator.text("2 rules.")).toExist()
				yield* play.click(button("Update Now"))
				yield* publishUntil("the update", () => fetched.length === 2)
				expect(fetched).toEqual([
					"https://easylist.to/easylist/easyprivacy.txt",
					"https://easylist.to/easylist/easyprivacy.txt",
				])
			}),
		"Memory",
		{
			services: {
				blockingLists: Layer.succeed(BlockingLists, {
					fetch: (url) =>
						Effect.sync(() => {
							fetched.push(url)
							return Option.some("! Title: A list\n||tracker.example^\n||pixel.example^\n")
						}),
				}),
			},
		},
	)
})
