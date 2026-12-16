import { SplitId } from "@bark/protocol"
import { sidebar } from "./rune/fixture.ts"
import { mountOverlay, runPlay } from "./test-play.ts"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { PALETTE_EXIT_MS } from "./overlay-exit.ts"
import { TAB_DRAG } from "./SplitDrop.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

it("keeps the active split and pinned tabs when clearing Today, then restores a filtered archived tab", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const archivedUrl = "https://archive.example/"
			browser.openTab(archivedUrl, true, "Today")
			const otherUrl = "https://other.example/"
			browser.openTab(otherUrl, true, "Today")
			const pinned = browser.openTab("https://pinned.example/", true, "Pinned")
			const dragged = browser.openTab("https://dragged.example/", true, "Today")
			const active = browser.openTab("https://active.example/", true, "Today")
			yield* publish

			yield* app.fire(Locator.attr("data-tab", dragged), "dragstart")
			yield* publish
			const leftEdge = Locator.attr("class", "split-drop-edge left")
			yield* play.drop(leftEdge, { data: { [TAB_DRAG]: dragged } })
			yield* publish
			expect(browser.state().splits[0]?.tabs).toEqual([dragged, active])
			yield* play.expect(leftEdge).toBeAbsent()

			yield* app
				.expect(HtmlLocator.role("button", { name: "dragged.example" }))
				.toHaveAttribute("aria-current", "page")
			expect(browser.activeTabId()).toBe(dragged)

			yield* app.click(HtmlLocator.role("button", { name: "Clear" }))
			yield* publish
			expect(browser.state().tabs.map(({ id }) => id)).toEqual(
				expect.arrayContaining([pinned, dragged, active]),
			)
			expect(browser.state().tabs).toHaveLength(3)
			expect(browser.state().splits[0]?.tabs).toEqual([dragged, active])
			browser.runUserAction("ShowArchive", "Ui")
			yield* publish
			expect(browser.state().archive.tabs).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ url: archivedUrl, reason: "Cleared" }),
					expect.objectContaining({ url: otherUrl, reason: "Cleared" }),
				]),
			)

			const query = HtmlLocator.role("combobox", { name: "Search the Archive" })
			yield* play.type(query, "archive.example")
			yield* play.expect(HtmlLocator.role("option", { name: /archive\.example/ })).toExist()
			yield* play.expect(HtmlLocator.role("option", { name: /other\.example/ })).toBeAbsent()
			yield* play.keydown(query, "Enter")
			yield* publishUntil("the restored tab", () =>
				browser.state().tabs.some((tab) => tab.url === archivedUrl),
			)
			const restored = browser.state().tabs.find((tab) => tab.url === archivedUrl)
			expect(restored).toMatchObject({ zone: "Today", id: browser.activeTabId() })
			yield* TestClock.adjust(PALETTE_EXIT_MS)

			yield* play.expect(HtmlLocator.role("dialog", { name: "Archive" })).toBeAbsent()
			yield* app
				.expect(HtmlLocator.role("button", { name: "archive.example" }))
				.toHaveAttribute("aria-current", "page")
			browser.runUserAction("ShowArchive", "Ui")
			yield* publish
			yield* play.expect(HtmlLocator.role("option", { name: /other\.example/ })).toExist()
			yield* play.expect(HtmlLocator.role("option", { name: /archive\.example/ })).toBeAbsent()
		}),
	))

it("closes a pinned folder tab and keeps it, then archives it from the sleeping row", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const id = browser.openTab("https://work.example/", true, "Today")
			yield* publish
			yield* app.click(HtmlLocator.role("button", { name: "New" }))
			yield* publish
			yield* play.click(HtmlLocator.role("menuitem", { name: /New Folder/ }))
			yield* publish
			const folderName = Locator.attr("aria-label", "Folder Name")
			yield* app.type(folderName, "Work")
			yield* app.keydown(folderName, "Enter")
			yield* publish
			const folder = HtmlLocator.role("button", { name: "Work" })
			yield* app.drop(folder, { data: { [TAB_DRAG]: id }, height: 30, y: 20 })
			yield* publish

			const tab = HtmlLocator.role("button", { name: "work.example" })
			const close = HtmlLocator.role("button", { name: "Close work.example and Keep It Pinned" })
			const archive = HtmlLocator.role("button", { name: "Archive work.example" })
			yield* app.click(close)
			yield* publish
			expect(browser.state().tabs.find((item) => item.id === id)).toMatchObject({
				zone: "Pinned",
				folder: browser.state().folders[0]?.id,
				asleep: true,
			})
			yield* app.expect(archive).toHaveAttribute("title", "Archive This Tab")

			yield* app.click(archive)
			yield* publishUntil(
				"the archived tab",
				() => !browser.state().tabs.some((item) => item.id === id),
			)
			yield* app.expect(tab).toBeAbsent()
			yield* app.expect(folder).toExist()
			browser.runUserAction("ShowArchive", "Ui")
			yield* publishUntil("the Archive", () =>
				browser.state().archive.tabs.some((item) => item.url === "https://work.example/"),
			)
		}),
	))

it("previews the right split edge, clears it on leave and rejects a fifth pane", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			const base = sidebar(5)
			const dragged = base.tabs[4]!.id
			const state = { ...base, overlay: { _tag: "SplitDrop" as const, tab: dragged } }
			yield* shell.state(state)
			const edge = Locator.attr("class", "split-drop-edge right")
			const preview = Locator.attr("class", "split-drop-preview right")
			yield* play.fire(edge, "dragenter")
			yield* play.expect(preview).toExist()
			yield* play.fire(Locator.attr("class", "split-drop-edge right over"), "dragleave")
			yield* play.expect(preview).toBeAbsent()
			yield* play.drop(edge, { data: { [TAB_DRAG]: dragged } })
			expect(shell.sent).toEqual([{ _tag: "SplitWithTab", id: dragged, side: "Right" }])
			yield* shell.state({
				...state,
				splits: [
					{
						id: SplitId.make("full"),
						tabs: base.tabs.slice(0, 4).map((t) => t.id),
						sizes: [0.25, 0.25, 0.25, 0.25],
					},
				],
			})
			yield* play.expect(edge).toBeAbsent()
			yield* play.expect(Locator.text("Split View shows up to 4 tabs")).toExist()
		}),
	))
