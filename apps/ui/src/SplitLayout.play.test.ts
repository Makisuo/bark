import { MIN_PANE_LENGTH, type TabId } from "@bark/protocol"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { publish, withBrowserPlay } from "./test-browser-play.ts"
import type { memoryEngine } from "../../shell/src/engine/portable/memory.ts"

type Memory = ReturnType<typeof memoryEngine>

interface Rect {
	readonly x: number
	readonly y: number
	readonly width: number
	readonly height: number
}

/** Where the shell last laid the page loaded from `url`. */
const boundsOf = (memory: Memory, url: string): Rect | undefined => {
	const view = memory.commands.findLast((cmd) => cmd.op === "navigate" && cmd.url === url)
	if (view === undefined || !("id" in view)) return undefined
	const placed = memory.commands.findLast((cmd) => cmd.op === "bounds" && cmd.id === view.id)
	return placed?.op === "bounds" ? placed.rect : undefined
}

/** The view the page loaded from `url` is in, and whether the shell last gave it the keyboard. */
const viewOf = (memory: Memory, url: string) => {
	const view = memory.commands.findLast((cmd) => cmd.op === "navigate" && cmd.url === url)
	return view !== undefined && "id" in view ? view.id : undefined
}
const hasKeyboard = (memory: Memory, url: string) => {
	const focused = memory.commands.findLast((cmd) => cmd.op === "focus")
	return focused !== undefined && "id" in focused && focused.id === viewOf(memory, url)
}

const shortcut = (memory: Memory, key: string) => {
	const win = memory.commands.find((cmd) => cmd.op === "window")
	if (win !== undefined && "id" in win) memory.emit({ _tag: "Shortcut", id: win.id, key })
}

const splitOfState = (browser: { state: () => { splits: ReadonlyArray<{ tabs: ReadonlyArray<TabId> }> } }) =>
	browser.state().splits[0]

it("flips a split to stacked panes, lays the pages top to bottom and keeps it across a restart", () =>
	withBrowserPlay(
		({ app, memory }, browser) =>
			Effect.gen(function* () {
				const top = "https://top.example/"
				const bottom = "https://bottom.example/"
				const second = browser.openTab(bottom, true, "Today")
				browser.openTab(top, true, "Today")
				browser.run({ _tag: "SplitWithTab", id: second, side: "Right" })
				yield* publish
				const before = [boundsOf(memory, top), boundsOf(memory, bottom)]
				expect(before[0]?.y).toBe(before[1]?.y)
				expect(before[0]?.x).toBeLessThan(before[1]?.x ?? 0)

				browser.runUserAction("FlipSplit", "Ui")
				yield* publish
				expect(browser.state().splits[0]?.orientation).toBe("Vertical")
				yield* app.expect(Locator.attr("class", "split-panes vertical")).toExist()
				const after = [boundsOf(memory, top), boundsOf(memory, bottom)]
				expect(after[0]?.x).toBe(after[1]?.x)
				expect(after[0]?.width).toBe(after[1]?.width)
				expect(after[0]?.y).toBeLessThan(after[1]?.y ?? 0)
			}),
		"Memory",
		{
			afterRestart: ({ app }, browser) =>
				Effect.gen(function* () {
					yield* publish
					expect(browser.state().splits[0]?.orientation).toBe("Vertical")
					yield* app.expect(Locator.attr("class", "split-panes vertical")).toExist()
					// Flipping again lays the panes side by side once more.
					browser.runUserAction("FlipSplit", "Ui")
					yield* publish
					expect(browser.state().splits[0]?.orientation).toBe("Horizontal")
					yield* app.expect(Locator.attr("class", "split-panes")).toExist()
				}),
		},
	))

it("expands the focused pane until the other keeps Arc's 220, and a divider double-click evens them", () =>
	withBrowserPlay(({ app, memory }, browser) =>
		Effect.gen(function* () {
			const left = "https://left.example/"
			const right = "https://right.example/"
			const second = browser.openTab(right, true, "Today")
			browser.openTab(left, true, "Today")
			browser.run({ _tag: "SplitWithTab", id: second, side: "Right" })
			yield* publish
			expect(browser.activeTabId()).toBe(second)

			browser.runUserAction("ExpandSplitPane", "Ui")
			yield* publish
			expect(boundsOf(memory, left)?.width).toBe(MIN_PANE_LENGTH)
			expect(boundsOf(memory, right)?.width).toBeGreaterThan(MIN_PANE_LENGTH * 3)
			// A second Expand changes nothing.
			const expanded = browser.state().splits[0]?.sizes
			browser.runUserAction("ExpandSplitPane", "Ui")
			yield* publish
			expect(browser.state().splits[0]?.sizes).toEqual(expanded)

			yield* app.fire(Locator.attr("class", "split-divider"), "dblclick")
			yield* publish
			expect(browser.state().splits[0]?.sizes).toEqual([0.5, 0.5])
			expect(boundsOf(memory, left)?.width).toBe(boundsOf(memory, right)?.width)
		}),
	))

it("focuses a pane with ⌃⇧2 and closes the focused one with ⌃⇧−, the split keeping the rest", () =>
	withBrowserPlay(({ app, memory }, browser) =>
		Effect.gen(function* () {
			const b = browser.openTab("https://b.example/", true, "Today")
			const c = browser.openTab("https://c.example/", true, "Today")
			const a = browser.openTab("https://a.example/", true, "Today")
			browser.run({ _tag: "SplitWithTab", id: b, side: "Right" })
			browser.run({ _tag: "SplitWithTab", id: c, side: "Right" })
			yield* publish
			expect(splitOfState(browser)?.tabs).toEqual([a, b, c])

			shortcut(memory, "⌃⇧2")
			yield* publish
			expect(browser.activeTabId()).toBe(b)
			// The pane's page takes the keyboard, so typing goes there.
			expect(hasKeyboard(memory, "https://b.example/")).toBe(true)
			shortcut(memory, "⌃⇧1")
			yield* publish
			expect(browser.activeTabId()).toBe(a)
			expect(hasKeyboard(memory, "https://a.example/")).toBe(true)
			// There is no fourth pane to go to.
			shortcut(memory, "⌃⇧4")
			yield* publish
			expect(browser.activeTabId()).toBe(a)

			shortcut(memory, "⌃⇧2")
			yield* publish
			shortcut(memory, "⌃⇧-")
			yield* publish
			expect(browser.state().tabs.some((tab) => tab.id === b)).toBe(false)
			expect(splitOfState(browser)?.tabs).toEqual([a, c])
			yield* app.expect(Locator.attr("aria-label", "Split View")).toExist()
		}),
	))

it("takes a Pinned pane out of the split with ⌃⇧−, keeping it pinned, its neighbour focused", () =>
	withBrowserPlay(({ app, memory }, browser) =>
		Effect.gen(function* () {
			const b = browser.openTab("https://b.example/", true, "Pinned")
			const c = browser.openTab("https://c.example/", true, "Pinned")
			const a = browser.openTab("https://a.example/", true, "Pinned")
			browser.run({ _tag: "SplitWithTab", id: b, side: "Right" })
			browser.run({ _tag: "SplitWithTab", id: c, side: "Right" })
			yield* publish
			expect(splitOfState(browser)?.tabs).toEqual([a, b, c])
			shortcut(memory, "⌃⇧1")
			yield* publish
			shortcut(memory, "⌃⇧-")
			yield* publish
			expect(browser.state().tabs.find((tab) => tab.id === a)).toMatchObject({ zone: "Pinned" })
			// The split stays on screen with its neighbour focused, not the pane that left.
			expect(splitOfState(browser)?.tabs).toEqual([b, c])
			expect(browser.activeTabId()).toBe(b)
			expect(hasKeyboard(memory, "https://b.example/")).toBe(true)
			yield* app.expect(Locator.attr("aria-label", "Split View")).toExist()
		}),
	))

it("swaps a pane with any other of a split of three from its menu's Swap With", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const b = browser.openTab("https://b.example/", true, "Today")
			const c = browser.openTab("https://c.example/", true, "Today")
			const a = browser.openTab("https://a.example/", true, "Today")
			browser.run({ _tag: "SplitWithTab", id: b, side: "Right" })
			browser.run({ _tag: "SplitWithTab", id: c, side: "Right" })
			yield* publish
			yield* app.fire(HtmlLocator.role("button", { name: "a.example" }), "contextmenu", {
				x: 40,
				y: 120,
			})
			yield* publish
			yield* play.click(HtmlLocator.role("menuitem", { name: "Swap With" }))
			yield* publish
			yield* play.click(HtmlLocator.role("menuitem", { name: "c.example" }))
			yield* publish
			expect(splitOfState(browser)?.tabs).toEqual([c, b, a])
		}),
	))

it("swaps two panes from a split tab's menu, the places keeping their sizes", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const right = browser.openTab("https://right.example/", true, "Today")
			const left = browser.openTab("https://left.example/", true, "Today")
			browser.run({ _tag: "SplitWithTab", id: right, side: "Right" })
			const id = browser.state().splits[0]?.id
			if (id !== undefined) browser.run({ _tag: "ResizeSplit", id, sizes: [0.7, 0.3] })
			yield* publish

			yield* app.fire(HtmlLocator.role("button", { name: "left.example" }), "contextmenu", {
				x: 40,
				y: 120,
			})
			yield* publish
			yield* play.click(HtmlLocator.role("menuitem", { name: "Swap Panes" }))
			yield* publish
			expect(browser.state().splits[0]).toMatchObject({ tabs: [right, left], sizes: [0.7, 0.3] })
		}),
	))

// Arc's ⌃⇧= opens an empty pane with its command bar, and Esc closes both. Bark opens no pane
// until something is picked, so Esc leaves the page as it was: no pane, no tab, the split unchanged.
it("leaves no empty pane behind when Split View with New Tab is dismissed with Esc", () =>
	withBrowserPlay(({ app, play }, browser) =>
		Effect.gen(function* () {
			const right = browser.openTab("https://right.example/", true, "Today")
			const left = browser.openTab("https://left.example/", true, "Today")
			browser.run({ _tag: "SplitWithTab", id: right, side: "Right" })
			yield* publish
			const tabs = browser.state().tabs.length
			browser.runUserAction("SplitView", "Ui")
			yield* publish
			const field = HtmlLocator.role("combobox", { name: "Search or enter URL" })
			yield* play.expect(field).toExist()
			yield* play.keydown(field, "Escape")
			yield* publish
			expect(browser.state().overlay).toBeNull()
			expect(browser.state().tabs).toHaveLength(tabs)
			expect(browser.state().splits[0]?.tabs).toEqual([left, right])
			yield* app.expect(Locator.attr("class", "split-pane")).toExist()
		}),
	))

// ⌃⇧1 to ⌃⇧6 are a spreadsheet's number formats, and ⌃⇧− an editor's Go Forward: with no split on screen
// the window leaves them to the page.
it("takes ⌃⇧1–4 and ⌃⇧− from the page only while a split is on screen", () =>
	withBrowserPlay(({ memory }, browser) =>
		Effect.gen(function* () {
			const taken = () => {
				const win = memory.commands.find((cmd) => cmd.op === "window" && cmd.role === "main")
				const bound = memory.commands.findLast(
					(cmd) =>
						(cmd.op === "shortcuts" || cmd.op === "window") && "id" in cmd && cmd.id === win?.id,
				)
				return bound !== undefined && "shortcuts" in bound ? bound.shortcuts : []
			}
			const right = browser.openTab("https://right.example/", true, "Today")
			browser.openTab("https://left.example/", true, "Today")
			yield* publish
			expect(taken()).not.toContain("⌃⇧1")
			expect(taken()).not.toContain("⌃⇧-")
			// Bark's other shortcuts stay Bark's.
			expect(taken()).toContain("⌘T")

			browser.run({ _tag: "SplitWithTab", id: right, side: "Right" })
			yield* publish
			expect(taken()).toEqual(expect.arrayContaining(["⌃⇧1", "⌃⇧2", "⌃⇧3", "⌃⇧4", "⌃⇧-", "⌘T"]))

			browser.runUserAction("SeparateSplit", "Ui")
			yield* publish
			expect(taken()).not.toContain("⌃⇧2")
		}),
	))
