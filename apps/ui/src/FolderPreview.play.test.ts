import type { FolderId } from "@bark/protocol"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import type { Browser } from "../../shell/src/browser.ts"
import { PREVIEW } from "./folder-preview.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

const header = (id: FolderId) => Locator.attr("data-folder-header", id)
const preview = HtmlLocator.role("dialog", { name: "Reading" })
const search = HtmlLocator.role("combobox", { name: "Search Reading" })
/** The preview's rows: the palette, kept drawn under it, has options of its own. */
const rows = Locator.inside(preview, HtmlLocator.role("option"))

/**
 * A collapsed folder "Reading" holding news and docs, with a folder inside holding mail, each shown in
 * turn (docs last), and another tab on screen. Gives the folder and the tabs.
 */
const readingFolder = (browser: Browser["Service"]) =>
	Effect.gen(function* () {
		const news = browser.openTab("https://news.example/", true, "Today")
		const mail = browser.openTab("https://mail.example/", true, "Today")
		const docs = browser.openTab("https://docs.example/", true, "Today")
		yield* publish
		browser.runUserAction("NewFolder", "Ui")
		yield* publish
		const outer = browser.state().folders[0]!.id
		browser.run({ _tag: "RenameFolder", id: outer, name: "Reading" })
		browser.run({ _tag: "MovePinnedTab", id: news, folder: outer, index: 0 })
		browser.run({ _tag: "MovePinnedTab", id: docs, folder: outer, index: 1 })
		yield* publish
		// A folder inside it, with mail.
		browser.runUserAction("NewFolder", "Ui")
		yield* publish
		const inner = browser.state().folders.find((each) => each.id !== outer)!.id
		browser.run({ _tag: "RenameFolder", id: inner, name: "Inbox" })
		browser.run({ _tag: "MoveFolder", id: inner, parent: outer, index: 2 })
		browser.run({ _tag: "MovePinnedTab", id: mail, folder: inner, index: 0 })
		yield* publish
		// Shown in turn, a moment apart: news, mail, docs. Then something else is on screen.
		for (const id of [news, mail, docs]) {
			yield* TestClock.adjust("10 millis")
			browser.run({ _tag: "SelectTab", id })
			yield* publish
		}
		yield* TestClock.adjust("10 millis")
		browser.openTab("https://elsewhere.example/", true, "Today")
		browser.run({ _tag: "ToggleFolderCollapsed", id: outer })
		yield* publish
		return { folder: outer, news, mail, docs }
	})

type App = Parameters<Parameters<typeof withBrowserPlay>[0]>[0]["app"]

/** Rests the pointer on the folder's header long enough to preview it. */
const rest = (app: App, id: FolderId) =>
	Effect.gen(function* () {
		yield* app.fire(header(id), "mouseenter")
		yield* TestClock.adjust(PREVIEW.hoverMs)
		yield* publish
	})

const shown = (browser: Browser["Service"]) =>
	browser.state().tabs.find((tab) => tab.id === browser.state().activeTabId)?.url

it("previews a collapsed folder after a rest on its header, its tabs and its folders' the last shown first", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const { folder } = yield* readingFolder(browser)
			// Passing over it shows nothing.
			yield* app.fire(header(folder), "mouseenter")
			yield* TestClock.adjust(PREVIEW.hoverMs - 100)
			yield* app.fire(header(folder), "mouseleave")
			yield* TestClock.adjust(200)
			yield* publish
			expect(browser.state().overlay).toBeNull()
			// Resting on it does.
			yield* rest(app, folder)
			expect(browser.state().overlay).toMatchObject({ _tag: "FolderPreview", folder })
			yield* play.expect(preview).toExist()
			yield* play.expect(rows).toHaveCount(3)
			yield* play.expect(Locator.attr("id", "fp-row-0")).toHaveText(/docs\.example/)
			yield* play.expect(Locator.attr("id", "fp-row-1")).toHaveText(/mail\.example/)
			yield* play.expect(Locator.attr("id", "fp-row-2")).toHaveText(/news\.example/)
			// The first row is lit.
			yield* play.expect(Locator.attr("id", "fp-row-0")).toHaveAttribute("aria-selected", "true")
		}),
	))

it("narrows the rows as it is searched, says when nothing matches, and opens the row Enter or a click picks", () =>
	withBrowserPlay(({ app, play, commands }, browser) =>
		Effect.gen(function* () {
			const { folder, mail } = yield* readingFolder(browser)
			yield* rest(app, folder)
			// The arrows move the light, round the ends.
			const lit = (at: number) => Locator.attr("id", `fp-row-${at}`)
			yield* play.keydown(search, "ArrowDown")
			yield* play.expect(lit(1)).toHaveAttribute("aria-selected", "true")
			yield* play.keydown(search, "ArrowUp")
			yield* play.keydown(search, "ArrowUp")
			yield* play.expect(lit(2)).toHaveAttribute("aria-selected", "true")
			yield* play.type(search, "zzz")
			yield* publish
			yield* play.expect(Locator.text("No tabs matching that search 🤔")).toExist()
			yield* play.expect(rows).toHaveCount(0)
			yield* play.type(search, "MAIL")
			yield* publish
			yield* play.expect(rows).toHaveCount(1)
			yield* play.keydown(search, "Enter")
			yield* publish
			expect(browser.state().activeTabId).toBe(mail)
			expect(browser.state().overlay).toBeNull()
			// Again, and a click on a row.
			yield* TestClock.adjust(200)
			yield* publish
			yield* rest(app, folder)
			const before = commands.length
			yield* play.click(Locator.attr("id", "fp-row-2"))
			yield* publish
			expect(shown(browser)).toBe("https://news.example/")
			// Closed before the tab is shown, so the fading card never puts it first.
			const sent = commands.slice(before)
			expect(sent).toContain("CloseOverlay")
			expect(sent.indexOf("CloseOverlay")).toBeLessThan(sent.indexOf("SelectTab"))
			expect(browser.state().overlay).toBeNull()
		}),
	))

it("closes on Escape and once the pointer has left both the header and the card, and never for an open folder", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const { folder } = yield* readingFolder(browser)
			yield* rest(app, folder)
			yield* play.keydown("document", "Escape")
			yield* publish
			expect(browser.state().overlay).toBeNull()
			yield* TestClock.adjust(200)
			yield* publish
			// Crossing from the header to the card keeps it; leaving the card for elsewhere closes it.
			yield* rest(app, folder)
			yield* play.fire(Locator.attr("aria-label", "Open Reading"), "mouseleave")
			yield* play.fire(preview, "mouseenter")
			yield* TestClock.adjust(400)
			yield* publish
			expect(browser.state().overlay?._tag).toBe("FolderPreview")
			yield* play.fire(preview, "mouseleave")
			yield* TestClock.adjust(200)
			yield* publish
			expect(browser.state().overlay).toBeNull()
			yield* TestClock.adjust(200)
			yield* publish
			// Opened, the folder shows its tabs itself.
			browser.run({ _tag: "ToggleFolderCollapsed", id: folder })
			yield* publish
			yield* rest(app, folder)
			expect(browser.state().overlay).toBeNull()
		}),
	))

it("opens the folder from the header's stand-in under the card", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const { folder } = yield* readingFolder(browser)
			yield* rest(app, folder)
			yield* play.click(Locator.attr("aria-label", "Open Reading"))
			yield* publish
			expect(browser.state().overlay).toBeNull()
			expect(browser.state().folders.find((each) => each.id === folder)?.collapsed).toBe(false)
			// Collapsed and previewed again, it goes with the sidebar when that is hidden.
			browser.run({ _tag: "ToggleFolderCollapsed", id: folder })
			yield* TestClock.adjust(200)
			yield* publish
			yield* rest(app, folder)
			expect(browser.state().overlay?._tag).toBe("FolderPreview")
			browser.runUserAction("ToggleSidebar", "Ui")
			yield* publish
			expect(browser.state().overlay).toBeNull()
		}),
	))

it("goes once its folder is dragged from the header under it, which keeps its drag", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const { folder } = yield* readingFolder(browser)
			yield* rest(app, folder)
			expect(browser.state().overlay?._tag).toBe("FolderPreview")
			// The overlay lets the header's presses through (`holeOf`), so the drag starts on the header itself.
			yield* app.fire(header(folder), "dragstart")
			yield* publish
			expect(browser.state().overlay?._tag).not.toBe("FolderPreview")
			yield* app.expect(Locator.attr("data-folder-header", folder)).toExist()
			yield* app.fire(header(folder), "dragend")
			yield* publish
		}),
	))

it("doesn't open over a sidebar hidden while the pointer rested on the header", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const { folder } = yield* readingFolder(browser)
			yield* app.fire(header(folder), "mouseenter")
			yield* TestClock.adjust(PREVIEW.hoverMs - 100)
			browser.runUserAction("ToggleSidebar", "Ui")
			yield* publish
			yield* TestClock.adjust(200)
			yield* publish
			expect(browser.state().overlay).toBeNull()
		}),
	))

type Memory = Parameters<Parameters<typeof withBrowserPlay>[0]>[0]["memory"]
/** The pages the shell has given the keyboard to since `from`, in the host's command log. */
const focusedSince = (memory: Memory, from: number) =>
	memory.commands.slice(from).flatMap((command) => (command.op === "focus" ? [command.id] : []))

it("leaves the keyboard where it was until the pointer comes onto the card, and gives it back after", () =>
	withBrowserPlay(({ app, play, memory }, browser) =>
		Effect.gen(function* () {
			const { folder } = yield* readingFolder(browser)
			// Resting on the header while typing in the page: the keys stay with the page.
			const before = memory.commands.length
			yield* rest(app, folder)
			expect(browser.state().overlay?._tag).toBe("FolderPreview")
			expect(focusedSince(memory, before)).toEqual([])
			// Closed without being used, it leaves the keyboard alone too.
			yield* play.fire(Locator.attr("aria-label", "Open Reading"), "mouseleave")
			yield* TestClock.adjust(200)
			yield* publish
			expect(browser.state().overlay).toBeNull()
			expect(focusedSince(memory, before)).toEqual([])
			yield* TestClock.adjust(200)
			yield* publish

			// On the card, it takes the keyboard, and its field has it; closed, the keyboard goes back.
			yield* rest(app, folder)
			const opened = memory.commands.length
			yield* play.fire(preview, "mouseenter")
			yield* publish
			const took = focusedSince(memory, opened)
			expect(took).toHaveLength(1)
			yield* play.keydown(search, "Escape")
			yield* publish
			expect(browser.state().overlay).toBeNull()
			expect(focusedSince(memory, opened)).toHaveLength(2)
			expect(focusedSince(memory, opened)[1]).not.toBe(took[0])
		}),
	))

it("doesn't pop up after a click collapses an open folder, nor while a tab is dragged or renamed", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const { folder, news } = yield* readingFolder(browser)
			browser.run({ _tag: "ToggleFolderCollapsed", id: folder })
			yield* publish
			// Open, the pointer comes onto it and clicks it shut while it rests there.
			yield* app.fire(header(folder), "mouseenter")
			yield* app.fire(Locator.inside(header(folder), Locator.tag("button")), "click")
			// The sidebar hears it shut before the rest is up.
			yield* publish
			yield* TestClock.adjust(PREVIEW.hoverMs + 100)
			yield* publish
			expect(browser.state().folders.find((each) => each.id === folder)?.collapsed).toBe(true)
			expect(browser.state().overlay).toBeNull()
			// A drag going over it.
			yield* app.fire(Locator.attr("data-tab", news), "dragstart")
			yield* rest(app, folder)
			expect(browser.state().overlay?._tag).not.toBe("FolderPreview")
			yield* app.fire(Locator.attr("data-tab", news), "dragend")
			yield* publish
			// A tab's name being edited.
			browser.run({ _tag: "EditTabName", id: news })
			yield* publish
			yield* rest(app, folder)
			expect(browser.state().overlay).toBeNull()
		}),
	))

it("lists its tabs again when one held is shown while it is up, the last shown first, the light kept on its tab", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const { folder, news, mail, docs } = yield* readingFolder(browser)
			yield* rest(app, folder)
			const order = () => {
				const overlay = browser.state().overlay
				return overlay?._tag === "FolderPreview" ? overlay.order : []
			}
			expect(order()).toEqual([docs, mail, news])
			const lit = (name: string) =>
				play
					.expect(Locator.inside(Locator.attr("aria-selected", "true"), Locator.text(name)))
					.toExist()
			yield* play.keydown(search, "ArrowDown")
			yield* lit("mail.example")
			// News is shown (from a link, a shortcut): the same tabs, in another order, and mail still lit.
			yield* TestClock.adjust("10 millis")
			browser.run({ _tag: "SelectTab", id: news })
			yield* publish
			expect(order()).toEqual([news, docs, mail])
			yield* lit("mail.example")
		}),
	))

it("goes with its folder once that is opened, emptied or gone, and lists the tabs it holds now", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const { folder, news, mail, docs } = yield* readingFolder(browser)
			yield* rest(app, folder)
			// A tab put in it while it shows is listed; one taken out is not.
			const more = browser.openTab("https://more.example/", false, "Today")
			browser.run({ _tag: "MovePinnedTab", id: more, folder, index: 0 })
			browser.run({ _tag: "MovePinnedTab", id: news, folder: null, index: 0 })
			yield* publish
			yield* play.expect(rows).toHaveCount(3)
			yield* play.expect(Locator.inside(preview, Locator.text("more.example"))).toExist()
			// Opened from elsewhere (the folder's menu, sync), it goes.
			browser.run({ _tag: "ToggleFolderCollapsed", id: folder })
			yield* publish
			expect(browser.state().overlay).toBeNull()
			browser.run({ _tag: "ToggleFolderCollapsed", id: folder })
			yield* TestClock.adjust(200)
			yield* publish
			yield* app.fire(header(folder), "mouseleave")
			yield* rest(app, folder)
			expect(browser.state().overlay?._tag).toBe("FolderPreview")
			// Emptied, it goes, and never says nothing matched a search it never had.
			for (const id of [more, mail, docs])
				browser.run({ _tag: "MovePinnedTab", id, folder: null, index: 0 })
			yield* publish
			expect(browser.state().overlay).toBeNull()
			yield* play.expect(Locator.text("No tabs matching that search 🤔")).toBeAbsent()
			// Gone with its profile's switch too.
			browser.run({ _tag: "MovePinnedTab", id: docs, folder, index: 0 })
			yield* TestClock.adjust(200)
			yield* publish
			yield* app.fire(header(folder), "mouseleave")
			yield* rest(app, folder)
			expect(browser.state().overlay?._tag).toBe("FolderPreview")
			const first = browser.state().activeProfileId
			browser.runUserAction("NewProfile", "Ui")
			yield* publishUntil("the second profile", () => browser.state().profiles.length === 2)
			expect(browser.state().activeProfileId).not.toBe(first)
			expect(browser.state().overlay?._tag).not.toBe("FolderPreview")
			browser.run({ _tag: "CloseOverlay" })
			browser.run({ _tag: "SelectProfile", id: first })
			yield* publish
		}),
	))

it("keeps resting on a header when the pointer leaves another one it came from", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const { folder } = yield* readingFolder(browser)
			const inner = browser.state().folders.find((each) => each.id !== folder)!.id
			// The pointer comes onto this header before the one it came from says it left.
			yield* app.fire(header(folder), "mouseenter")
			yield* app.fire(header(inner), "mouseleave")
			yield* TestClock.adjust(PREVIEW.hoverMs)
			yield* publish
			expect(browser.state().overlay).toMatchObject({ _tag: "FolderPreview", folder })
		}),
	))
