import type { TabId } from "@bark/protocol"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { TAB_DRAG } from "./SplitDrop.ts"
import { publish, withBrowserPlay } from "./test-browser-play.ts"

const surface = Locator.attr("class", "split-drop-surface")
const page = { width: 1000, height: 600 }

type Views = Parameters<Parameters<typeof withBrowserPlay>[0]>[0]

/** Drags the tab's sidebar row over the page to `x`, `y`, shows where it lands, and lets it go there. */
const dragTo = (
	{ app, play }: Views,
	id: TabId,
	x: number,
	y: number,
	shows: "insert" | "replace",
	label: string,
) =>
	Effect.gen(function* () {
		yield* app.fire(Locator.attr("data-tab", id), "dragstart")
		yield* publish
		yield* play.fire(surface, "dragover", { x, y, ...page })
		yield* publish
		yield* play.expect(Locator.attr("class", `split-drop-preview ${shows}`)).toExist()
		yield* play.expect(Locator.text(label)).toExist()
		yield* play.drop(surface, { data: { [TAB_DRAG]: id }, x, y, ...page })
		yield* publish
		yield* play.expect(surface).toBeAbsent()
	})

it("follows the tab across all four edges and opens it on the last side shown", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const dragged = browser.openTab("https://notes.example/", true, "Today")
			const active = browser.openTab("https://guide.example/", true, "Today")
			yield* publish
			yield* app.fire(Locator.attr("data-tab", dragged), "dragstart")
			yield* publish
			for (const [x, y, label] of [
				[80, 300, "Split left"],
				[500, 20, "Split above"],
				[500, 580, "Split below"],
				[950, 300, "Split right"],
			] as const) {
				yield* play.fire(surface, "dragover", { x, y, ...page })
				yield* publish
				yield* play.expect(Locator.text(label)).toExist()
				expect(browser.state().splits).toHaveLength(0)
			}
			yield* play.drop(surface, { data: { [TAB_DRAG]: dragged }, x: 950, y: 300, ...page })
			yield* publish
			yield* play.expect(Locator.text("Split right")).toBeAbsent()
			expect(browser.state().splits[0]).toMatchObject({
				tabs: [active, dragged],
				orientation: "Horizontal",
				sizes: [0.5, 0.5],
			})
			expect(browser.activeTabId()).toBe(dragged)
		}),
	))

it("lets go in the middle without splitting or changing the active page", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const dragged = browser.openTab("https://notes.example/", false, "Today")
			const active = browser.openTab("https://guide.example/", true, "Today")
			const row = Locator.attr("data-tab", dragged)
			yield* publish
			yield* app.fire(row, "dragstart")
			yield* publish
			yield* play.expect(Locator.attr("class", "split-drop-card")).toExist()
			yield* play.expect(Locator.text("notes.example")).toExist()
			yield* play.fire(surface, "dragover", { x: 940, y: 300, ...page })
			yield* publish
			yield* play.expect(Locator.text("Split right")).toExist()
			const middle = { x: 500, y: 300, ...page }
			yield* play.fire(surface, "dragover", middle)
			yield* publish
			yield* play.expect(Locator.text("Split right")).toBeAbsent()
			yield* play.drop(surface, { data: { [TAB_DRAG]: dragged }, ...middle })
			yield* app.fire(row, "dragend")
			yield* publish
			yield* play.expect(surface).toBeAbsent()
			expect(browser.state().splits).toHaveLength(0)
			expect(browser.activeTabId()).toBe(active)
		}),
	))

it("says why a Favorite, or the page's own tab, splits nothing wherever it is dropped", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const favorite = browser.openTab("https://home.example/", false, "Favorite")
			const active = browser.openTab("https://guide.example/", true, "Today")
			yield* publish
			for (const [id, says] of [
				[favorite, "Favorites can’t be in Split View"],
				[active, "Drag another tab here to split"],
			] as const) {
				browser.run({ _tag: "BeganTabDrag", id })
				yield* publish
				yield* play.fire(surface, "dragover", { x: 950, y: 300, ...page })
				yield* publish
				yield* play.expect(Locator.attr("class", "split-drop-card")).toExist()
				yield* play.expect(Locator.text(says)).toExist()
				yield* play.expect(Locator.text("Split right")).toBeAbsent()
				browser.run({ _tag: "DropTabOnPage", id, point: { x: 950, y: 300, ...page } })
				browser.run({ _tag: "EndedTabDrag" })
				yield* publish
				yield* play.expect(surface).toBeAbsent()
				expect(browser.state().splits).toHaveLength(0)
				expect(browser.activeTabId()).toBe(active)
			}
			yield* app.expect(Locator.attr("data-tab", favorite)).toExist()
		}),
	))

it("stacks a tab dropped on a lone page's bottom edge under it", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const dragged = browser.openTab("https://below.example/", true, "Today")
			const active = browser.openTab("https://above.example/", true, "Today")
			yield* publish
			yield* dragTo(views, dragged, 500, 580, "insert", "Split below")
			expect(browser.state().splits[0]).toMatchObject({
				tabs: [active, dragged],
				orientation: "Vertical",
			})
			expect(browser.activeTabId()).toBe(dragged)
			yield* views.app.expect(Locator.attr("class", "split-panes vertical")).toExist()
		}),
	))

it("opens a pane between two panes where the drop lands in the gap", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const right = browser.openTab("https://right.example/", true, "Today")
			const middle = browser.openTab("https://middle.example/", true, "Today")
			const left = browser.openTab("https://left.example/", true, "Today")
			browser.run({ _tag: "SplitWithTab", id: right, side: "Right" })
			yield* publish
			yield* dragTo(views, middle, 500, 300, "insert", "Add pane")
			expect(browser.state().splits[0]).toMatchObject({
				tabs: [left, middle, right],
				orientation: "Horizontal",
			})
		}),
	))

it("replaces the pane a tab is dropped in the middle of, which goes back to the sidebar", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const right = browser.openTab("https://right.example/", true, "Today")
			const incoming = browser.openTab("https://incoming.example/", true, "Today")
			const left = browser.openTab("https://left.example/", true, "Today")
			browser.run({ _tag: "SplitWithTab", id: right, side: "Right" })
			if (browser.state().splits[0] !== undefined)
				browser.run({ _tag: "ResizeSplit", id: browser.state().splits[0]!.id, sizes: [0.7, 0.3] })
			yield* publish
			// The left pane is 0.7 of the page: its middle is well inside it.
			yield* dragTo(views, incoming, 350, 300, "replace", "Replace pane")
			expect(browser.state().splits[0]).toMatchObject({ tabs: [incoming, right], sizes: [0.7, 0.3] })
			expect(browser.activeTabId()).toBe(incoming)
			expect(browser.state().tabs.some((tab) => tab.id === left)).toBe(true)
		}),
	))
