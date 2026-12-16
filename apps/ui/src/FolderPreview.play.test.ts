import type { FolderId } from "@bark/protocol"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import type { Browser } from "../../shell/src/browser.ts"
import { PREVIEW } from "./folder-preview.ts"
import { publish, withBrowserPlay } from "./test-browser-play.ts"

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
	withBrowserPlay(({ app, play }, browser) =>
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
			yield* play.click(Locator.attr("id", "fp-row-2"))
			yield* publish
			expect(shown(browser)).toBe("https://news.example/")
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
