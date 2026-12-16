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
const dragTo = ({ app, play }: Views, id: TabId, x: number, y: number, shows: string) =>
	Effect.gen(function* () {
		yield* app.fire(Locator.attr("data-tab", id), "dragstart")
		yield* publish
		yield* play.fire(surface, "dragover", { x, y, ...page })
		yield* publish
		yield* play.expect(Locator.attr("class", `split-drop-preview ${shows}`)).toExist()
		yield* play.drop(surface, { data: { [TAB_DRAG]: id }, x, y, ...page })
		yield* publish
		yield* play.expect(surface).toBeAbsent()
	})

it("stacks a tab dropped on a lone page's bottom edge under it", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const dragged = browser.openTab("https://below.example/", true, "Today")
			const active = browser.openTab("https://above.example/", true, "Today")
			yield* publish
			yield* dragTo(views, dragged, 500, 580, "insert")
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
			yield* dragTo(views, middle, 500, 300, "insert")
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
			yield* dragTo(views, incoming, 350, 300, "replace")
			expect(browser.state().splits[0]).toMatchObject({ tabs: [incoming, right], sizes: [0.7, 0.3] })
			expect(browser.activeTabId()).toBe(incoming)
			expect(browser.state().tabs.some((tab) => tab.id === left)).toBe(true)
		}),
	))
