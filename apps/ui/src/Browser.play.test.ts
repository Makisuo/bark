import { ShellCommand } from "@bark/protocol"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { SHARED_DRAG } from "./app/def.ts"
import { TAB_DRAG } from "./SplitDrop.ts"
import { PALETTE_EXIT_MS, THEME_EDITOR_EXIT_MS } from "./overlay-exit.ts"
import { savedTabs } from "../../shell/src/saved.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

it("starts onboarding on a fresh profile and skips only the build on a key press", () =>
	withBrowserPlay(
		({ play }, browser) =>
			Effect.gen(function* () {
				expect(browser.state().overlay).toMatchObject({ _tag: "Intro", onboarding: true })
				yield* play.press("Escape")
				yield* publish
				yield* play.expect(HtmlLocator.role("button", { name: /Get Started/ })).toExist()
				yield* TestClock.adjust("3 seconds")
				expect(browser.state().overlay?._tag).toBe("Intro")
			}),
		"FirstLaunch",
	))

it.each(["Memory", "Hybrid"] as const)("opens a tab through the %s engine and updates the overlay", (mode) =>
	withBrowserPlay(
		({ app, play }, browser) =>
			Effect.gen(function* () {
				yield* app.click(HtmlLocator.role("button", { name: "New Tab" }))
				yield* publish
				const field = HtmlLocator.role("combobox", { name: "Search or enter URL" })
				const url = mode === "Hybrid" ? "https://www.netflix.com/browse" : "https://example.org/test"
				yield* play.type(field, url)
				yield* play.keydown(field, "Enter")
				yield* publish

				yield* TestClock.adjust(PALETTE_EXIT_MS)
				expect(browser.state().tabs.map((t) => t.url)).toContain(url)
				expect(browser.state().overlay).toBeNull()
				if (mode === "Hybrid") expect(browser.state().engineTrial?.current).toBe("WebKit")
				yield* play
					.expect(HtmlLocator.role("dialog", { name: "Command Bar", hidden: true }))
					.toHaveAttribute("inert")
				yield* play
					.expect(HtmlLocator.role("combobox", { name: "Search or enter URL", hidden: true }))
					.toHaveValue("")
			}),
		mode,
	),
)

it("opens feedback from the sidebar and cancels without sending", () =>
	withBrowserPlay(({ app, play, commands }, browser) =>
		Effect.gen(function* () {
			yield* app.click(HtmlLocator.role("button", { name: "Send Feedback" }))
			yield* publish
			yield* play.expect(HtmlLocator.role("dialog", { name: "Send Feedback" })).toExist()
			yield* play.type(Locator.attr("aria-label", "Title"), "Discard this draft")
			yield* play.click(HtmlLocator.role("button", { name: "Cancel" }))
			yield* publish
			expect(browser.state().overlay).toBeNull()
			yield* TestClock.adjust(PALETTE_EXIT_MS)
			yield* play.expect(HtmlLocator.role("dialog", { name: "Send Feedback" })).toBeAbsent()
			expect(commands).toContain("CloseOverlay")
			expect(commands).not.toContain("SubmitFeedback")
		}),
	))

it("opens and dismisses downloads through the sidebar", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			yield* app.click(HtmlLocator.role("button", { name: "Downloads" }))
			yield* publish
			yield* play.expect(HtmlLocator.role("dialog", { name: "Downloads" })).toExist()
			yield* play.press("Escape")
			yield* publish
			expect(browser.state().overlay).toBeNull()
		}),
	))

it("creates a folder, pins a dropped tab into it and toggles the folder", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const id = browser.openTab("https://work.example/", true, "Today")
			yield* publish
			yield* app.click(HtmlLocator.role("button", { name: "New" }))
			yield* publish
			yield* play.click(HtmlLocator.role("menuitem", { name: /New Folder/ }))
			yield* publish
			const field = Locator.attr("aria-label", "Folder Name")
			yield* app.type(field, "Work")
			yield* app.keydown(field, "Enter")
			yield* publish
			const folder = HtmlLocator.role("button", { name: "Work" })
			yield* app.drop(folder, { data: { [TAB_DRAG]: id }, height: 30, y: 20 })
			yield* publish
			const work = browser.state().folders.find((item) => item.name === "Work")
			expect(work).toBeDefined()
			expect(browser.state().tabs.find((tab) => tab.id === id)).toMatchObject({
				zone: "Pinned",
				folder: work?.id,
			})
			yield* app.click(folder)
			yield* publish
			yield* app.expect(folder).toHaveAttribute("aria-expanded", "false")
			yield* app.click(folder)
			yield* publish
			yield* app.expect(folder).toHaveAttribute("aria-expanded", "true")
		}),
	))

it("opens a second pane from the split palette and restores a single tab on close", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const original = browser.openTab("https://first.example/", true, "Today")
			browser.runUserAction("SplitView", "Ui")
			yield* publish
			const field = HtmlLocator.role("combobox", { name: "Search or enter URL" })
			yield* play.type(field, "https://second.example/")
			yield* play.keydown(field, "Enter")
			yield* publish
			const split = Locator.attr("aria-label", "Split View")
			yield* app.expect(split).toExist()
			const second = browser.state().tabs.find((tab) => tab.url === "https://second.example/")
			expect(second).toBeDefined()
			expect(browser.state().splits[0]?.tabs).toEqual([original, second?.id])
			yield* app.click(HtmlLocator.role("button", { name: "Close second.example" }))
			yield* publish
			yield* app.expect(split).toBeAbsent()
			expect(browser.state().tabs.some((tab) => tab.id === second?.id)).toBe(false)
			expect(browser.activeTabId()).toBe(original)
		}),
	))

it("applies a theme mode to the active profile and reflects it after reopening", () =>
	withBrowserPlay(({ play }, browser) =>
		Effect.gen(function* () {
			browser.runUserAction("EditTheme", "Ui")
			yield* publish
			const dark = HtmlLocator.role("button", { name: "Dark" })
			yield* play.expect(dark).toHaveAttribute("aria-pressed", "false")
			yield* play.click(dark)
			yield* publish
			yield* play.expect(dark).toHaveAttribute("aria-pressed", "true")
			yield* play.press("Escape")
			yield* publish
			expect(browser.state().overlay).toBeNull()
			yield* TestClock.adjust(THEME_EDITOR_EXIT_MS)
			yield* play.expect(dark).toBeAbsent()
			browser.runUserAction("EditTheme", "Ui")
			yield* publish
			yield* play.expect(dark).toHaveAttribute("aria-pressed", "true")
			const state = browser.state()
			expect(state.profiles.find((profile) => profile.id === state.activeProfileId)?.themeId).toBe(
				state.themeId,
			)
			expect(state.themes.find((theme) => theme.id === state.themeId)?.look).toMatchObject({
				_tag: "Fixed",
				backdrop: { scheme: "Dark" },
			})
		}),
	))

it.each([
	["ImportFromArc", "Arc isn’t on this computer"],
	["ImportBookmarks", "No other browser here"],
] as const)("shows an empty %s scan without reading local profiles", (action, heading) =>
	withBrowserPlay(({ play }, browser) =>
		Effect.gen(function* () {
			browser.runUserAction(action, "Ui")
			yield* publish
			yield* play.expect(Locator.text(heading)).toExist()
			yield* play.click(HtmlLocator.role("button", { name: "Close" }))
			yield* publish
			expect(browser.state().overlay).toBeNull()
		}),
	),
)

it("clears Copy Link feedback when site controls reopen during the previous exit", () =>
	withBrowserPlay(({ play }, browser) =>
		Effect.gen(function* () {
			browser.openTab("https://controls.example/", true, "Today")
			const open = () =>
				browser.run({ _tag: "OpenSiteControls", anchor: { x: 120, y: 20, width: 28, height: 28 } })
			open()
			yield* publish
			const button = (name: string) => HtmlLocator.role("button", { name })
			yield* play.click(button("Copy Link"))
			yield* publish
			yield* play.expect(button("Copied")).toExist()
			yield* play.press("Escape")
			yield* publish
			yield* play
				.expect(HtmlLocator.role("dialog", { name: "Site Controls", hidden: true }))
				.toHaveAttribute("inert")
			open()
			yield* publish
			yield* play.expect(button("Copy Link")).toExist()
			yield* play.click(button("Zoom In"))
			yield* publish
			yield* TestClock.adjust(200)
			expect(browser.state().overlay?._tag).toBe("SiteControls")
			expect(browser.state().toast).toBeNull()
			yield* play.expect(Locator.text("110%")).toExist()
		}),
	))

it("forgets a filtered Archive entry without restoring it or removing other entries", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			browser.openTab("https://discard.example/", true, "Today")
			browser.openTab("https://keep.example/", true, "Today")
			const current = browser.openTab("https://active.example/", true, "Today")
			yield* publish
			yield* app.click(HtmlLocator.role("button", { name: "Clear" }))
			yield* publish
			browser.runUserAction("ShowArchive", "Ui")
			yield* publish
			const field = Locator.attr("aria-label", "Search the Archive")
			yield* play.type(field, "discard")
			yield* play.click(HtmlLocator.role("button", { name: "Remove from Archive" }))
			const empty = Locator.text("No matching tabs. Try a different title or address.")
			yield* publishUntil("the filtered Archive to empty", () => play.root.query(empty) !== undefined)

			expect(browser.activeTabId()).toBe(current)
			expect(browser.state().archive.tabs.map((tab) => tab.url)).toEqual(["https://keep.example/"])
			yield* play.expect(field).toHaveValue("discard")
			yield* play.expect(HtmlLocator.role("option", { name: /discard.example/ })).toBeAbsent()
		}),
	))

it("opens a shared Favorite once per profile and stays in the current profile", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const first = browser.state().activeProfileId
			const id = browser.openTab("https://work.example/", true, "Favorite")
			browser.runUserAction("NewProfile", "Ui")
			while (browser.state().activeProfileId === first) yield* publish
			yield* publish
			const second = browser.state().activeProfileId
			const shared = HtmlLocator.role("button", { name: /Shared from / })
			yield* app.expect(shared).toBeAbsent()
			browser.runUserAction("ShowSettings", "Ui")
			yield* publish
			const toggle = HtmlLocator.role("switch", { name: "Share Favorites across profiles" })
			yield* play.click(toggle)
			yield* publish
			expect(browser.state().shareFavorites).toBe(true)
			expect(browser.state().tabs.some((tab) => tab.id === id)).toBe(false)
			browser.runUserAction("ShowSettings", "Ui")
			yield* publish
			yield* app.click(shared)
			yield* publish
			expect(browser.state().activeProfileId).toBe(second)
			const local = browser.state().activeTabId
			expect(local).not.toBe(id)
			expect(browser.state().tabs.find((tab) => tab.id === local)).toMatchObject({
				url: "https://work.example/",
				zone: "Favorite",
			})
			yield* app.expect(shared).toHaveAttribute("aria-current", "page")
			expect(browser.state().tabs.filter((tab) => tab.zone === "Today")).toHaveLength(0)
			browser.openTab("https://other.example/", true, "Today")
			yield* publish
			yield* app.click(shared)
			yield* publish
			expect(browser.state().activeProfileId).toBe(second)
			expect(browser.state().activeTabId).toBe(local)
			expect(browser.state().tabs.filter((tab) => tab.url === "https://work.example/")).toHaveLength(1)
			browser.runUserAction("ShowSettings", "Ui")
			yield* publish
			yield* play.click(toggle)
			yield* publish
			yield* app.expect(shared).toBeAbsent()
			expect(browser.state().tabs.some((tab) => tab.id === local)).toBe(false)
			expect(
				browser
					.state()
					.profiles.find((owner) => owner.id === first)
					?.tabs.find((tab) => tab.id === id)?.zone,
			).toBe("Favorite")
		}),
	))

it("keeps Private Favorites separate in both directions", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			browser.run(ShellCommand.cases.SetShareFavorites.make({ enabled: true }))
			browser.openTab("https://work.example/", true, "Favorite")
			browser.runUserAction("NewPrivateProfile", "Ui")
			while (!browser.privateOnScreen()) yield* publish
			browser.openTab("https://private.example/", true, "Favorite")
			yield* publish
			yield* app.expect(HtmlLocator.role("button", { name: /Shared from / })).toBeAbsent()
		}),
	))

it("adopts a matching Today page and releases it when the source Favorite is removed", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const first = browser.state().activeProfileId
			const url = "https://work.example/"
			const id = browser.openTab(url, true, "Favorite")
			browser.run(ShellCommand.cases.SetShareFavorites.make({ enabled: true }))
			browser.runUserAction("NewProfile", "Ui")
			while (browser.state().activeProfileId === first) yield* publish
			const local = browser.openTab(url, true, "Today")
			yield* publish
			const shared = HtmlLocator.role("button", { name: /Shared from / })
			yield* app.click(shared)
			yield* publish
			yield* app.expect(shared).toHaveAttribute("aria-current", "page")
			expect(browser.state().tabs).toMatchObject([{ id: local, zone: "Favorite" }])
			browser.run(
				ShellCommand.cases.NavigateTab.make({ id: local, input: "https://work.example/next" }),
			)
			yield* publish
			yield* app.click(shared)
			yield* publish
			expect(browser.state().tabs).toMatchObject([
				{ id: local, zone: "Favorite", url: "https://work.example/next" },
			])
			browser.run(ShellCommand.cases.RemoveTab.make({ id }))
			yield* publish
			yield* app.expect(shared).toBeAbsent()
			expect(browser.state().tabs).toMatchObject([{ id: local, zone: "Today" }])
		}),
	))

it("keeps the same Favorite order across profiles after sharing is re-enabled", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const first = browser.state().activeProfileId
			const share = (enabled: boolean) =>
				browser.run(ShellCommand.cases.SetShareFavorites.make({ enabled }))
			share(true)
			browser.runUserAction("NewProfile", "Ui")
			while (browser.state().activeProfileId === first) yield* publish
			const second = browser.state().activeProfileId
			browser.openTab("https://google.example/", true, "Favorite")
			browser.run(ShellCommand.cases.SelectProfile.make({ id: first }))
			share(false)
			browser.openTab("https://youtube.example/", true, "Favorite")
			yield* publish
			const order = () =>
				app.root
					.all(
						Locator.inside(
							Locator.attr("class", "profile-pane active"),
							Locator.attr("class", "favorite-select"),
						),
					)
					.map((node) => node.attrs?.["aria-label"]?.split(" — ")[0])
			expect(order()).toEqual(["youtube.example"])
			share(true)
			yield* publish
			expect(order()).toEqual(["google.example", "youtube.example"])
			browser.run(ShellCommand.cases.SelectProfile.make({ id: second }))
			yield* publish
			expect(order()).toEqual(["google.example", "youtube.example"])
		}),
	))

it("interleaves Favorites from different profiles and remembers the grid after toggling", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const first = browser.state().activeProfileId
			const a = browser.openTab("https://a.example/", true, "Favorite")
			const b = browser.openTab("https://b.example/", true, "Favorite")
			browser.runUserAction("NewProfile", "Ui")
			while (browser.state().activeProfileId === first) yield* publish
			const second = browser.state().activeProfileId
			const c = browser.openTab("https://c.example/", true, "Favorite")
			const share = (enabled: boolean) =>
				browser.run(ShellCommand.cases.SetShareFavorites.make({ enabled }))
			const tile = (name: RegExp) =>
				Locator.inside(
					Locator.attr("class", "profile-pane active"),
					HtmlLocator.role("button", { name }),
				)
			share(true)
			yield* publish
			expect(browser.state().sharedFavoriteOrder).toEqual([c, a, b])
			yield* app.drop(tile(/^b\.example/), { data: { [TAB_DRAG]: c }, width: 52, x: 5 })
			yield* publish
			expect(browser.state().sharedFavoriteOrder).toEqual([a, c, b])
			browser.run(ShellCommand.cases.SelectProfile.make({ id: first }))
			yield* publish
			yield* app.drop(tile(/^b\.example/), { data: { [SHARED_DRAG]: c }, width: 52, x: 48 })
			yield* publish
			expect(browser.state().sharedFavoriteOrder).toEqual([a, b, c])
			yield* app.drop(tile(/^a\.example/), { data: { [SHARED_DRAG]: c }, width: 52, x: 48 })
			yield* publish
			expect(browser.state().sharedFavoriteOrder).toEqual([a, c, b])
			share(false)
			yield* publish
			yield* app.expect(tile(/^c\.example/)).toBeAbsent()
			expect(
				browser
					.state()
					.tabs.filter((tab) => tab.zone === "Favorite")
					.map((tab) => tab.id),
			).toEqual([a, b])
			const d = browser.openTab("https://d.example/", true, "Favorite")
			share(true)
			yield* publish
			expect(browser.state().sharedFavoriteOrder).toEqual([a, c, b, d])
			browser.run(ShellCommand.cases.SelectProfile.make({ id: second }))
			yield* publish
			expect(browser.state().sharedFavoriteOrder).toEqual([a, c, b, d])
			expect(
				browser
					.state()
					.tabs.filter((tab) => tab.zone === "Favorite")
					.map((tab) => tab.id),
			).toEqual([c])
		}),
	))

it("returns a borrowed Today tab on disable and ignores stale drops from other profiles", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const first = browser.state().activeProfileId
			const url = "https://borrowed.example/"
			const source = browser.openTab(url, true, "Favorite")
			browser.runUserAction("NewProfile", "Ui")
			while (browser.state().activeProfileId === first) yield* publish
			const second = browser.state().activeProfileId
			const own = browser.openTab("https://local.example/", true, "Favorite")
			const borrowed = browser.openTab(url, true, "Today")
			browser.run(ShellCommand.cases.SetShareFavorites.make({ enabled: true }))
			yield* publish
			const shared = Locator.inside(
				Locator.attr("class", "profile-pane active"),
				HtmlLocator.role("button", { name: /Shared from / }),
			)
			yield* app.click(shared)
			yield* publish
			yield* app.expect(shared).toHaveAttribute("aria-current", "page")
			expect(browser.state().sharedFavoriteOrder).toEqual([own, source])
			browser.run(ShellCommand.cases.SetShareFavorites.make({ enabled: false }))
			browser.run(ShellCommand.cases.MoveSharedFavorite.make({ id: source, index: 0 }))
			yield* publish
			yield* app.expect(shared).toBeAbsent()
			expect(browser.state().activeProfileId).toBe(second)
			expect(browser.state().activeTabId).toBe(borrowed)
			expect(browser.state().tabs).toMatchObject([
				{ id: own, zone: "Favorite" },
				{ id: borrowed, zone: "Today", url },
			])
			browser.run(ShellCommand.cases.SetShareFavorites.make({ enabled: true }))
			yield* publish
			expect(browser.state().sharedFavoriteOrder).toEqual([own, source])
			yield* app.click(shared)
			yield* publish
			expect(browser.state().activeTabId).toBe(borrowed)
			expect(browser.state().tabs).toHaveLength(2)
		}),
	))

it("switches to an unopened shared Favorite from the palette, renames it from its menu and sleeps it on middle-click", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const first = browser.state().activeProfileId
			const remote = browser.openTab("https://linear.example/", true, "Favorite")
			browser.run(ShellCommand.cases.SetShareFavorites.make({ enabled: true }))
			browser.runUserAction("NewProfile", "Ui")
			while (browser.state().activeProfileId === first) yield* publish
			const second = browser.state().activeProfileId
			const today = browser.openTab("https://today.example/", true, "Today")
			yield* publish
			// A new profile opens on the command bar: search it for the unopened shared Favorite and switch to it.
			expect(browser.state().overlay).toEqual({ _tag: "Palette", mode: "NewTab" })
			yield* play.type(HtmlLocator.role("combobox"), "linear")
			yield* publish
			yield* play.click(HtmlLocator.role("option", { name: /linear\.example/ }))
			yield* publish
			expect(browser.state().activeProfileId).toBe(second)
			const local = browser.state().activeTabId!
			expect(local).not.toBe(remote)
			expect(browser.state().tabs.find((tab) => tab.id === local)?.url).toBe("https://linear.example/")
			// Middle-clicking the shared Favorite tile puts its local page to sleep and returns to Today.
			const sharedRow = Locator.inside(
				Locator.attr("class", "profile-pane active"),
				Locator.attr("data-tab", local),
			)
			yield* app.fire(sharedRow, "mouseup", { button: 1 })
			while (browser.state().activeTabId !== today) yield* publish
			expect(browser.state().tabs.find((tab) => tab.id === local)?.asleep).toBe(true)
			// Right-clicking the shared Favorite opens its menu and renames it inline under the grid.
			yield* app.fire(sharedRow, "contextmenu", { x: 24, y: 24 })
			yield* publish
			yield* play.click(HtmlLocator.role("menuitem", { name: "Rename Tab…" }))
			yield* publish
			const input = HtmlLocator.role("textbox", { name: "Tab Name" })
			yield* app.expect(input).toExist()
			yield* app.type(input, "Linear")
			yield* app.fire(input, "keydown", { key: "Enter" })
			yield* publish
			yield* app.expect(HtmlLocator.role("button", { name: /^Linear — Shared from / })).toExist()
		}),
	))

it("names the next tab and site engines independently in General settings", () =>
	withBrowserPlay(
		({ play }, browser) =>
			Effect.gen(function* () {
				const url = "https://routing.example/"
				const tab = browser.openTab(url, true, "Today")
				yield* publishUntil("first engine", () => browser.contentsOf(tab)?.url() === url)
				const settings = Effect.gen(function* () {
					browser.runUserAction("ShowSettings", "Ui")
					yield* publish
					yield* play.click(HtmlLocator.role("tab", { name: "General" }))
					yield* publish
				})
				const button = (name: string) => HtmlLocator.role("button", { name })
				yield* settings
				yield* play.click(button("Open in Reader"))
				yield* publishUntil(
					"tab moved to Reader",
					() =>
						browser.state().engineTrial?.current === "Reader" &&
						browser.contentsOf(tab)?.url() === url,
				)
				yield* settings
				yield* play.expect(button("Open in Canvas")).toExist()
				yield* play.click(button("Use Reader for This Site"))
				yield* publish
				expect(browser.state().engineTrial).toMatchObject({
					current: "Reader",
					siteEngine: "Reader",
					nextSite: "Canvas",
				})
			}),
		"Memory",
		{ engines: ["Text", "Reader", "Canvas"] },
	))

it("names a Favorite whose page's title is only white space by its address", () =>
	withBrowserPlay(({ app, memory }, browser) =>
		Effect.gen(function* () {
			const id = browser.openTab("https://blank.example/", true, "Favorite")
			yield* publish
			const page = browser.contentsOf(id)
			if (page === undefined) return yield* Effect.die(new Error("The Favorite has no page"))
			memory.emit({ _tag: "Title", id: page.id, title: "Blank" })
			yield* publish
			yield* app.expect(HtmlLocator.role("button", { name: "Blank" })).toExist()
			// `<title>&nbsp;</title>`: a tile named so is one a screen reader has nothing to say for.
			memory.emit({ _tag: "Title", id: page.id, title: "\u00a0" })
			yield* publish
			yield* app.expect(HtmlLocator.role("button", { name: "blank.example" })).toExist()
		}),
	))

it("names a Favorite saved with a blank title by its address while it sleeps", () =>
	withBrowserPlay(
		({ app }, browser) =>
			Effect.gen(function* () {
				yield* publish
				const saved = browser.state().tabs.find((tab) => tab.url === "https://blank.example/")
				expect(saved?.id).not.toBe(browser.state().activeTabId)
				yield* app.expect(HtmlLocator.role("button", { name: "blank.example" })).toExist()
			}),
		"Memory",
		{
			files: {
				[savedTabs.name]: savedTabs.write(
					["front", "blank"].map((name) => ({
						zone: "Favorite",
						url: `https://${name}.example/`,
						title: "\u00a0",
						favicon: null,
						pin: { url: `https://${name}.example/`, title: "\u00a0", favicon: null },
					})),
				),
			},
		},
	))

it("shows a new tab loading while its site's cookies are still on their way to its engine", () =>
	withBrowserPlay(
		({ memory, chromium }, browser) =>
			Effect.gen(function* () {
				for (const engine of [memory, chromium]) engine.delayCookies(200)
				// Opened in WebKit by its site's rule: the page is made at once, and sent there with the cookies.
				const id = browser.openTab("https://www.netflix.com/", true, "Today")
				const page = browser.contentsOf(id)
				if (page === undefined) return yield* Effect.die(new Error("The tab has no page"))
				const sent = () =>
					memory.commands.some((each) => each.op === "navigate" && each.id === page.id)
				expect([sent(), page.isLoading()]).toEqual([false, true])
				expect(browser.state().tabs.find((tab) => tab.id === id)?.loading).toBe(true)
				yield* TestClock.adjust("3 seconds")
				yield* publish
				expect(sent()).toBe(true)
				expect(browser.state().tabs.find((tab) => tab.id === id)?.loading).toBe(false)
			}),
		"Hybrid",
	))
