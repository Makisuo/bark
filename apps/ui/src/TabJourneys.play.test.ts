import { linksIn } from "@bark/protocol"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { FOLDER_DRAG } from "./app/def.ts"
import { MENU_EXIT_MS, PALETTE_EXIT_MS } from "./overlay-exit.ts"
import { TAB_DRAG } from "./SplitDrop.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

const button = (name: string) => HtmlLocator.role("button", { name })

it("reopens the last closed tab with its history and navigates to both boundaries", () =>
	withBrowserPlay(({ app, memory }, browser) =>
		Effect.gen(function* () {
			const first = "https://first.example/"
			const second = "https://second.example/"
			const id = browser.openTab(first, true, "Today")
			yield* publish
			yield* browser.contentsOf(id)!.loadAndWait(second)
			yield* publish
			yield* app.click(button("Close about:blank"))
			yield* publish
			yield* app.click(button("Close second.example"))
			yield* publish
			expect(browser.state().tabs).toHaveLength(0)
			yield* app.click(button("Reopen Closed Tab"))
			yield* publishUntil("the reopened page", () => browser.state().tabs[0]?.canGoBack === true)
			const restored = browser.state().tabs[0]!
			expect(restored).toMatchObject({ url: second, zone: "Today", id: browser.activeTabId() })
			yield* app.expect(button("second.example")).toHaveAttribute("aria-current", "page")
			yield* app.expect(button("Forward")).toBeDisabled()
			yield* app.click(button("Back"))
			yield* publish
			yield* app.expect(button("first.example")).toHaveAttribute("aria-current", "page")
			yield* app.expect(button("Back")).toBeDisabled()
			yield* app.click(button("Forward"))
			yield* publish
			yield* app.expect(button("second.example")).toHaveAttribute("aria-current", "page")
			yield* app.expect(button("Forward")).toBeDisabled()
			const page = browser.contentsOf(restored.id)!
			expect(page.history().entries.map((e) => e.url)).toEqual([first, second])
			yield* app.click(button("Reload"))
			yield* publish
			expect(memory.commands).toContainEqual({ op: "reload", id: page.id })
		}),
	))

it("offers Stop Loading in the palette while the page loads, and stops it", () =>
	withBrowserPlay(({ play, memory }, browser) =>
		Effect.gen(function* () {
			const id = browser.openTab("https://slow.example/", true, "Today")
			yield* publish
			const page = browser.contentsOf(id)!
			const stop = HtmlLocator.role("option", { name: /Stop Loading/ })
			const field = HtmlLocator.role("combobox", { name: "Search or enter URL" })
			browser.runUserAction("NewTab", "Ui")
			yield* publish
			yield* play.type(field, "stop load")
			yield* play.expect(stop).toBeAbsent()
			memory.emit({ _tag: "Start", id: page.id })
			yield* publish
			yield* play.click(stop)
			yield* publish
			expect(memory.commands).toContainEqual({ op: "stop", id: page.id })
		}),
	))

it("copies the URL without its trackers, and offers to only where there are some", () =>
	withBrowserPlay(({ play, memory }, browser) =>
		Effect.gen(function* () {
			const copy = HtmlLocator.role("option", { name: /Copy Clean URL/ })
			const typed = Effect.fnUntraced(function* () {
				browser.runUserAction("NewTab", "Ui")
				yield* publish
				yield* play.type(HtmlLocator.role("combobox", { name: "Search or enter URL" }), "copy clean")
			})
			browser.openTab("https://news.example/story?id=7", true, "Today")
			yield* publish
			yield* typed()
			yield* play.expect(copy).toBeAbsent()
			browser.run({ _tag: "CloseOverlay" })
			yield* TestClock.adjust(PALETTE_EXIT_MS)
			yield* publish
			browser.openTab("https://news.example/story?id=7&utm_source=mail&fbclid=x#top", true, "Today")
			yield* publish
			yield* typed()
			yield* play.click(copy)
			yield* publishUntil("the toast", () => browser.state().toast?.kind === "CopiedCleanUrl")
			expect(memory.commands.flatMap((each) => (each.op === "clipboard" ? [each.value] : []))).toEqual([
				"https://news.example/story?id=7#top",
			])
		}),
	))

it("renames a pinned tab on Enter or blur, cancels on Escape and restores its page title", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const id = browser.openTab("https://work.example/", true, "Pinned")
			yield* publish
			const field = Locator.attr("aria-label", "Tab Name")
			const edit = (
				before: string,
				typed: string,
				finish: "Enter" | "Escape" | "blur",
				after: string,
			) =>
				Effect.gen(function* () {
					yield* app.fire(button(before), "dblclick")
					yield* publish
					yield* app.expect(field).toHaveValue(before)
					yield* app.type(field, typed)
					if (finish === "blur") yield* app.blur(field)
					else yield* app.keydown(field, finish)
					yield* publish
					yield* app.expect(field).toBeAbsent()
					yield* app.expect(button(after)).toHaveAttribute("aria-current", "page")
					yield* app.expect(button("Close " + after + " and Keep It Pinned")).toExist()
					expect(browser.state().tabs.find((t) => t.id === id)?.name).toBe(
						after === "work.example" ? null : after,
					)
				})
			yield* edit("work.example", "  Reports  ", "Enter", "Reports")
			yield* edit("Reports", "Draft", "Escape", "Reports")
			yield* edit("Reports", "Budget", "blur", "Budget")
			yield* edit("Budget", "", "Enter", "work.example")
			yield* edit("work.example", "Pinned name", "Enter", "Pinned name")
			yield* app.drop(Locator.attr("class", "today-zone"), { data: { [TAB_DRAG]: id } })
			yield* publish
			expect(browser.state().tabs.find((t) => t.id === id)).toMatchObject({ name: null, zone: "Today" })
			yield* app.expect(button("work.example")).toExist()
		}),
	))

it("moves a folder with its tab, rejects a parent cycle and keeps the tab on removal", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const id = browser.openTab("https://docs.example/", true, "Today")
			const create = (name: string) =>
				Effect.gen(function* () {
					browser.runUserAction("NewFolder", "Ui")
					yield* publish
					const field = Locator.attr("aria-label", "Folder Name")
					yield* app.type(field, name)
					yield* app.keydown(field, "Enter")
					yield* publish
					return browser.state().folders.find((f) => f.name === name)!.id
				})
			const parent = yield* create("Work")
			const child = yield* create("Docs")
			const drop = (name: string, data: Record<string, string>) =>
				app.drop(button(name), { data, height: 30, y: 20 }).pipe(Effect.andThen(publish))
			yield* drop("Docs", { [TAB_DRAG]: id })
			yield* drop("Work", { [FOLDER_DRAG]: child })
			const folders = browser.state().folders
			expect(folders.find((f) => f.id === child)?.parent).toBe(parent)
			expect(browser.state().tabs.find((t) => t.id === id)?.folder).toBe(child)
			yield* drop("Docs", { [FOLDER_DRAG]: parent })
			expect(browser.state().folders).toEqual(folders)
			yield* app.fire(button("Docs"), "contextmenu", { x: 40, y: 120 })
			yield* publish
			yield* play.click(HtmlLocator.role("menuitem", { name: "Remove Folder, Keep Tabs" }))
			yield* publish
			yield* app.expect(button("Docs")).toBeAbsent()
			yield* app.expect(button("Work")).toExist()
			yield* app.expect(button("docs.example")).toExist()
			expect(browser.state().tabs.find((t) => t.id === id)).toMatchObject({
				zone: "Pinned",
				folder: parent,
			})
		}),
	))

it("keeps the folders of a collapsed folder collapsed when it is removed and its tabs kept", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const kept = browser.openTab("https://kept.example/", false, "Today")
			const deep = browser.openTab("https://deep.example/", false, "Today")
			browser.openTab("https://open.example/", true, "Today")
			const create = (name: string) =>
				Effect.gen(function* () {
					browser.runUserAction("NewFolder", "Ui")
					yield* publish
					const field = Locator.attr("aria-label", "Folder Name")
					yield* app.type(field, name)
					yield* app.keydown(field, "Enter")
					yield* publish
					return browser.state().folders.find((f) => f.name === name)!.id
				})
			const imported = yield* create("Imported")
			const work = yield* create("Work")
			const drop = (name: string, data: Record<string, string>) =>
				app.drop(button(name), { data, height: 30, y: 20 }).pipe(Effect.andThen(publish))
			yield* drop("Work", { [TAB_DRAG]: deep })
			yield* drop("Imported", { [FOLDER_DRAG]: work })
			yield* drop("Imported", { [TAB_DRAG]: kept })
			browser.run({ _tag: "ToggleFolderCollapsed", id: imported })
			yield* publish
			yield* app.expect(button("Work")).toBeAbsent()
			yield* app.fire(button("Imported"), "contextmenu", { x: 40, y: 120 })
			yield* publish
			yield* play.click(HtmlLocator.role("menuitem", { name: "Remove Folder, Keep Tabs" }))
			yield* publish
			yield* app.expect(button("Imported")).toBeAbsent()
			yield* app.expect(button("kept.example")).toExist()
			yield* app.expect(button("Work")).toExist()
			expect(browser.state().folders.find((f) => f.id === work)).toMatchObject({
				parent: null,
				collapsed: true,
			})
			yield* app.expect(button("deep.example")).toBeAbsent()
		}),
	))

it("copies a folder's links, in order and with its folders', which pasted at once make a folder again", () =>
	withBrowserPlay(({ app, play, memory }, browser) =>
		Effect.gen(function* () {
			const links = ["https://a.example/", "https://b.example/", "https://c.example/"]
			browser.run({ _tag: "OpenLinksInFolder", urls: links })
			yield* publish
			const trip = browser.state().folders[0]!.id
			browser.run({ _tag: "RenameFolder", id: trip, name: "Trip" })
			const tabs = browser.state().tabs.filter((tab) => tab.folder === trip)
			// The last two go in a folder of their own inside it.
			browser.run({ _tag: "CreateFolder", at: tabs[1]!.id, add: tabs[2]!.id })
			// A tab that has moved on is copied as the page it is pinned to.
			yield* browser.contentsOf(tabs[0]!.id)!.loadAndWait("https://a.example/elsewhere")
			yield* publish
			yield* app.fire(button("Trip"), "contextmenu", { x: 40, y: 120 })
			yield* publish
			yield* play.click(HtmlLocator.role("menuitem", { name: "Copy Links" }))
			yield* publish
			const copied = memory.commands.flatMap((cmd) => (cmd.op === "clipboard" ? [cmd.value] : []))
			expect(copied).toEqual([links.join("\n")])
			expect(linksIn(links.join("\n"))).toEqual(links)
			yield* publishUntil("the toast", () => browser.state().toast?.kind === "CopiedLinks")
		}),
	))

it("routes window shortcuts to the displayed tab and toggles the sidebar from its button and ⌘S", () =>
	withBrowserPlay(
		({ app, memory }, browser) =>
			Effect.gen(function* () {
				const id = browser.openTab("https://pins.example/", true, "Today")
				yield* publish
				const win = memory.commands.find((c) => c.op === "window")!
				memory.emit({ _tag: "Shortcut", id: win.id, key: "⌘D" })
				yield* publish
				expect(browser.state().tabs.find((t) => t.id === id)?.zone).toBe("Pinned")
				yield* app.expect(button("pins.example")).toHaveAttribute("aria-current", "page")
				yield* app.click(button("Hide Sidebar"))
				yield* publish
				expect(browser.state().sidebarVisible).toBe(false)
				// Hidden, the sidebar and the toggle in its top row are inert: ⌘S brings it back.
				yield* app.expect(button("Show Sidebar")).toBeAbsent()
				memory.emit({ _tag: "Shortcut", id: win.id, key: "⌘S" })
				yield* publish
				expect(browser.state().sidebarVisible).toBe(true)
				yield* app.expect(button("Hide Sidebar")).toHaveAttribute("aria-expanded", "true")
			}),
		// The Mac's layout, wherever the test runs: navigation in the sidebar's top row, not a top bar.
		"Memory",
		{ desktop: { drawsWindowButtons: false } },
	))

it("drops a split into Pinned as a pair, then detaches only the pane made a Favorite", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const right = browser.openTab("https://right.example/", true, "Today")
			const left = browser.openTab("https://left.example/", true, "Today")
			browser.run({ _tag: "SplitWithTab", id: right, side: "Right" })
			yield* publish
			const drag = button("right.example")
			const split = Locator.attr("aria-label", "Split View")
			const move = (hint: string) =>
				Effect.gen(function* () {
					yield* app.fire(drag, "dragstart")
					yield* app.drop(Locator.text(hint), { data: { [TAB_DRAG]: right } })
					yield* publish
				})
			yield* move("Drop here to pin")
			yield* app.expect(split).toExist()
			expect(browser.state().splits[0]?.tabs).toEqual([left, right])
			expect(
				browser
					.state()
					.tabs.filter((t) => t.zone === "Pinned")
					.map((t) => t.id),
			).toEqual([left, right])
			yield* move("Drop here to add to Favorites")
			yield* app.expect(split).toBeAbsent()
			yield* app.expect(Locator.inside(Locator.attr("class", "favorites"), drag)).toExist()
			expect(browser.state().splits).toEqual([])
			expect(browser.state().tabs.find((t) => t.id === left)?.zone).toBe("Pinned")
			expect(browser.state().tabs.find((t) => t.id === right)?.zone).toBe("Favorite")
		}),
	))

it("restores a closed tab in its original slot only in the profile that closed it", () =>
	withBrowserPlay(({ app, memory }, browser) =>
		Effect.gen(function* () {
			const personal = browser.state().activeProfileId
			const older = browser.openTab("https://older.example/", true, "Today")
			const middle = browser.openTab("https://middle.example/", true, "Today")
			const newer = browser.openTab("https://newer.example/", true, "Today")
			yield* publish
			yield* app.click(button("Close middle.example"))
			yield* publish
			expect(browser.state().closedTabs).toBe(1)
			browser.runUserAction("NewProfile", "Ui")
			yield* publishUntil("the second profile", () => browser.state().activeProfileId !== personal)
			browser.run({ _tag: "CloseOverlay" })
			yield* publish
			const win = memory.commands.find((c) => c.op === "window")!
			const press = (key: string) => memory.emit({ _tag: "Shortcut", id: win.id, key })
			expect(browser.state().closedTabs).toBe(0)
			const second = browser.activeTabId()
			press("⇧⌘T")
			yield* publish
			expect(browser.activeTabId()).toBe(second)
			press("⌃1")
			yield* publish
			expect(browser.state().activeProfileId).toBe(personal)
			expect(browser.state().closedTabs).toBe(1)
			press("⇧⌘T")
			yield* publish
			yield* app.expect(button("middle.example")).toHaveAttribute("aria-current", "page")
			const restored = browser.activeTabId()
			expect(restored).not.toBe(middle)
			expect(
				browser
					.state()
					.tabs.slice(0, 3)
					.map((t) => t.id),
			).toEqual([newer, restored, older])
			expect(browser.state().closedTabs).toBe(0)
			press("⌘1")
			yield* publish
			yield* app.expect(button("newer.example")).toHaveAttribute("aria-current", "page")
			press("⌃2")
			yield* publish
			expect(browser.activeTabId()).toBe(second)
		}),
	))

it("opens Bark's website and its GitHub repository in new tabs from Help and the palette", () =>
	withBrowserPlay(
		({ play }, browser) =>
			Effect.gen(function* () {
				const opened = () => {
					const { tabs, activeTabId } = browser.state()
					return { count: tabs.length, url: tabs.find((tab) => tab.id === activeTabId)?.url }
				}
				browser.openTab("https://first.example/", true, "Today")
				yield* publish
				const before = opened().count
				const choose = (name: string) =>
					Effect.gen(function* () {
						browser.run({ _tag: "ShowAppMenu", menu: "Help", x: 40, y: 30 })
						yield* publish
						yield* play.click(HtmlLocator.role("menuitem", { name }))
						yield* publish
						yield* TestClock.adjust(MENU_EXIT_MS)
					})
				yield* choose("Bark Website")
				expect(opened()).toEqual({ count: before + 1, url: "https://barkbrowser.com" })
				// Over Settings too, which makes way for the page.
				browser.runUserAction("ShowSettings", "Ui")
				yield* publish
				yield* choose("Bark on GitHub")
				expect(browser.state().overlay).toBeNull()
				expect(opened()).toEqual({ count: before + 2, url: "https://github.com/Makisuo/bark" })

				// Someone who never opens the menus finds them by typing.
				const pick = (text: string, name: RegExp) =>
					Effect.gen(function* () {
						browser.runUserAction("NewTab", "Ui")
						yield* publish
						yield* play.type(HtmlLocator.role("combobox", { name: "Search or enter URL" }), text)
						yield* play.click(HtmlLocator.role("option", { name }))
						yield* publish
						yield* TestClock.adjust(PALETTE_EXIT_MS)
					})
				yield* pick("website", /Bark Website/)
				expect(opened()).toEqual({ count: before + 3, url: "https://barkbrowser.com" })
				yield* pick("github", /Bark on GitHub/)
				expect(opened()).toEqual({ count: before + 4, url: "https://github.com/Makisuo/bark" })

				// A report being written is kept, and so is the page it is about: the new tab opens behind.
				const front = browser.activeTabId()
				const title = HtmlLocator.role("textbox", { name: "Title" })
				browser.runUserAction("SendFeedback", "Ui")
				yield* publish
				yield* play.type(title, "Crash on launch")
				yield* choose("Bark Website")
				yield* play.expect(title).toHaveValue("Crash on launch")
				expect(browser.activeTabId()).toBe(front)
				expect(browser.state().tabs).toHaveLength(before + 5)
				browser.runUserAction("SendFeedback", "Ui")
				yield* publish

				// The welcome goes on too.
				browser.runUserAction("ShowOnboarding", "Ui")
				yield* publish
				browser.runUserAction("OpenSourceCode", "Menu")
				yield* publish
				expect(browser.state().overlay?._tag).toBe("Intro")
				expect(browser.activeTabId()).toBe(front)
				expect(browser.state().tabs).toHaveLength(before + 6)
			}),
		"Memory",
		{ desktop: { drawsMenus: true } },
	))
