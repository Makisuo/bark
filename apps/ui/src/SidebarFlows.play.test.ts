import { SplitDropTarget, SplitId } from "@bark/protocol"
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
			const surface = Locator.attr("class", "split-drop-surface")
			yield* play.drop(surface, {
				data: { [TAB_DRAG]: dragged },
				x: 80,
				y: 300,
				width: 1000,
				height: 600,
			})
			yield* publish
			expect(browser.state().splits[0]?.tabs).toEqual([dragged, active])
			yield* play.expect(surface).toBeAbsent()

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

it("previews where a drop lands, clears it on leave and only replaces a pane of a full split", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			const base = sidebar(5)
			const dragged = base.tabs[4]!.id
			const right = SplitDropTarget.cases.Insert.make({ index: 1, orientation: "Horizontal" })
			const state = { ...base, overlay: { _tag: "SplitDrop" as const, tab: dragged, target: null } }
			yield* shell.state(state)
			const surface = Locator.attr("class", "split-drop-surface")
			const page = { width: 1000, height: 600 }
			yield* play.fire(surface, "dragover", { x: 950, y: 300, ...page })
			expect(shell.sent).toEqual([{ _tag: "HoverSplitDrop", target: right }])
			yield* shell.state({ ...state, overlay: { ...state.overlay, target: right } })
			yield* play.expect(Locator.attr("class", "split-drop-preview insert")).toExist()
			yield* play.fire(surface, "dragleave")
			expect(shell.sent.at(-1)).toEqual({ _tag: "HoverSplitDrop", target: null })
			yield* play.drop(surface, { data: { [TAB_DRAG]: dragged }, x: 950, y: 300, ...page })
			expect(shell.sent.at(-1)).toEqual({ _tag: "DropInSplit", id: dragged, target: right })

			const full = {
				...state,
				splits: [
					{
						id: SplitId.make("full"),
						tabs: base.tabs.slice(0, 4).map((t) => t.id),
						sizes: [0.25, 0.25, 0.25, 0.25],
						orientation: "Horizontal" as const,
					},
				],
			}
			yield* shell.state(full)
			yield* play.expect(Locator.text("Split View shows up to 4 tabs")).toExist()
			// A pane's end would open a fifth pane, which a full split refuses.
			const sent = shell.sent.length
			yield* play.fire(surface, "dragover", { x: 45, y: 300, ...page })
			expect(shell.sent).toHaveLength(sent)
			// Its middle takes the pane's place.
			const first = SplitDropTarget.cases.Replace.make({ index: 0 })
			yield* play.fire(surface, "dragover", { x: 125, y: 300, ...page })
			expect(shell.sent.at(-1)).toEqual({ _tag: "HoverSplitDrop", target: first })
			yield* shell.state({ ...full, overlay: { ...full.overlay, target: first } })
			yield* play.expect(Locator.attr("class", "split-drop-preview replace")).toExist()
			yield* play.expect(Locator.text("Split View shows up to 4 tabs")).toBeAbsent()
		}),
	))
