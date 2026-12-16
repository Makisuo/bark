import { NO_LINK_KEYS } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { publish, withBrowserPlay } from "./test-browser-play.ts"
import type { memoryEngine } from "../../shell/src/engine/portable/memory.ts"

type Memory = ReturnType<typeof memoryEngine>

/** The page loaded from `url` says something on the Split View links' channel (`split-link-page.ts`). */
const pageSays = (memory: Memory, url: string, payload: unknown) => {
	const view = memory.commands.findLast((cmd) => cmd.op === "navigate" && cmd.url === url)
	if (view !== undefined && "id" in view)
		memory.emit({ _tag: "Message", id: view.id, channel: Channel.splitLink, payload })
}

/** The view the page loaded from `url` is in. */
const viewOf = (memory: Memory, url: string) => {
	const view = memory.commands.findLast((cmd) => cmd.op === "navigate" && cmd.url === url)
	return view !== undefined && "id" in view ? view.id : undefined
}

// The click comes from the link script in Bark's isolated world (`link-page.ts`), after a person's ⌥ press
// on the page, which only the host says (`Pressed`).
it("opens an ⌥-clicked link in a new pane at the end of the split, focused, as Arc does", () =>
	withBrowserPlay(({ memory }, browser) =>
		Effect.gen(function* () {
			const b = browser.openTab("https://b.example/", true, "Today")
			const a = browser.openTab("https://a.example/", true, "Today")
			browser.run({ _tag: "SplitWithTab", id: b, side: "Right" })
			yield* publish
			// The link is clicked in the first pane, A | B with A focused.
			const page = viewOf(memory, "https://a.example/")
			expect(page).toBeDefined()
			if (page === undefined) return
			const keys = { ...NO_LINK_KEYS, alt: true }
			memory.emit({ _tag: "Pressed", id: page, ...keys })
			memory.emit({
				_tag: "Message",
				id: page,
				channel: Channel.link,
				payload: { _tag: "Click", url: "https://linked.example/", keys },
			})
			yield* publish
			const linked = browser.state().tabs.find((tab) => tab.url === "https://linked.example/")
			expect(browser.state().splits[0]?.tabs).toEqual([a, b, linked?.id])
			expect(browser.activeTabId()).toBe(linked?.id)
		}),
	))

it("stacks a link dropped at a lone page's bottom edge below it, and leaves the page its middle", () =>
	withBrowserPlay(({ memory }, browser) =>
		Effect.gen(function* () {
			const page = browser.openTab("https://page.example/", true, "Today")
			yield* publish
			const drop = (x: number, y: number) =>
				pageSays(memory, "https://page.example/", {
					_tag: "Drop",
					url: "https://dropped.example/",
					x,
					y,
					width: 1000,
					height: 600,
				})
			const before = browser.state().tabs.length
			drop(500, 300)
			yield* publish
			expect(browser.state().tabs).toHaveLength(before)
			drop(500, 590)
			yield* publish
			const dropped = browser.state().tabs.find((tab) => tab.url === "https://dropped.example/")
			expect(browser.state().splits[0]).toMatchObject({
				tabs: [page, dropped?.id],
				orientation: "Vertical",
			})
		}),
	))

// A page's own script can say a link was dropped with no drop at all, so a page only ever fills its own
// split: it never opens tabs of its own, however often it asks.
it("opens nothing from a page whose split is full, nor what is not the web or not a link", () =>
	withBrowserPlay(({ memory }, browser) =>
		Effect.gen(function* () {
			const urls = [
				"https://d.example/",
				"https://c.example/",
				"https://b.example/",
				"https://a.example/",
			]
			const [d, c, b] = urls.map((url) => browser.openTab(url, true, "Today"))
			for (const id of [b, c, d])
				if (id !== undefined) browser.run({ _tag: "SplitWithTab", id, side: "Right" })
			yield* publish
			expect(browser.state().splits[0]?.tabs).toHaveLength(4)
			const before = browser.state().tabs.length
			const edge = { x: 5, y: 300, width: 300, height: 600 }
			pageSays(memory, "https://a.example/", { _tag: "Drop", url: "javascript:alert(1)", ...edge })
			pageSays(memory, "https://a.example/", { _tag: "Drop", ...edge })
			pageSays(memory, "https://a.example/", { _tag: "Click", url: "https://fifth.example/" })
			for (let each = 0; each < 3; each++)
				pageSays(memory, "https://a.example/", {
					_tag: "Drop",
					url: "https://fifth.example/",
					...edge,
				})
			yield* publish
			expect(browser.state().tabs).toHaveLength(before)
			expect(browser.state().splits[0]?.tabs).toHaveLength(4)
		}),
	))

/** What the page in view `id` was last told of taking links into Split View, if it was told at all. */
const toldSplitLinks = (memory: Memory, id: number | undefined) => {
	const told = memory.scripts.findLast((each) => each.id === id && each.code.includes("bark-split-links"))
	return told === undefined ? undefined : told.code.includes("bark-split-links-on")
}

// A page that cannot take a pane keeps its drops, which do what they did without Split View links: the
// page's or the engine's own. The page takes them only once the shell says its tab can split.
it("lets only a tab on screen with room in its split take its links, and every other page keep them", () =>
	withBrowserPlay(({ memory }, browser) =>
		Effect.gen(function* () {
			const lone = "https://lone.example/"
			browser.openTab(lone, true, "Today")
			yield* publish
			expect(toldSplitLinks(memory, viewOf(memory, lone))).toBe(true)

			// A Favorite takes no split.
			const favorite = "https://favorite.example/"
			browser.openTab(favorite, true, "Favorite")
			yield* publish
			expect(toldSplitLinks(memory, viewOf(memory, favorite))).toBeUndefined()
			// Nor does a page off screen any more.
			expect(toldSplitLinks(memory, viewOf(memory, lone))).toBe(false)

			// A split of four has no room.
			const urls = [
				"https://d.example/",
				"https://c.example/",
				"https://b.example/",
				"https://a.example/",
			]
			const [d, c, b] = urls.map((url) => browser.openTab(url, true, "Today"))
			yield* publish
			expect(toldSplitLinks(memory, viewOf(memory, "https://a.example/"))).toBe(true)
			for (const id of [b, c, d])
				if (id !== undefined) browser.run({ _tag: "SplitWithTab", id, side: "Right" })
			yield* publish
			// Told it cannot, or never told it can, as the panes not shown before were.
			expect(toldSplitLinks(memory, viewOf(memory, "https://a.example/"))).toBe(false)
			for (const url of urls) expect(toldSplitLinks(memory, viewOf(memory, url))).not.toBe(true)

			// Peek's page and a Little Arc's are no tab's: they are never told they can split.
			// Peek opens from a Pinned tab's link.
			const pinned = "https://pinned.example/"
			browser.openTab(pinned, true, "Pinned")
			yield* publish
			const from = viewOf(memory, pinned)
			if (from !== undefined)
				memory.emit({
					_tag: "Open",
					id: from,
					url: "https://peek.example/",
					disposition: "ForegroundTab",
				})
			yield* publish
			expect(browser.state().peek).not.toBeNull()
			const win = memory.commands.find((cmd) => cmd.op === "window")
			if (win !== undefined && "id" in win) memory.emit({ _tag: "Shortcut", id: win.id, key: "⌃⌥⌘N" })
			yield* publish
			expect(memory.commands.some((cmd) => cmd.op === "window" && cmd.role === "little")).toBe(true)
			// The tabs' pages, the profile's first one too, and no other page.
			const tabPages = browser.state().tabs.map((tab) => browser.contentsOf(tab.id)?.id)
			const others = memory.scripts.filter(
				(each) =>
					!tabPages.some((page) => page === each.id) && each.code.includes("bark-split-links"),
			)
			expect(others).toEqual([])
			expect(toldSplitLinks(memory, viewOf(memory, "https://peek.example/"))).toBeUndefined()
			// Little Arc opened the page on screen in a page of its own.
			const little = viewOf(memory, pinned)
			const pinnedTab = browser.state().tabs.find((tab) => tab.url === pinned)
			expect(little).not.toBe(
				pinnedTab === undefined ? undefined : browser.contentsOf(pinnedTab.id)?.id,
			)
			expect(toldSplitLinks(memory, little)).toBeUndefined()
		}),
	))

it("tells a page again after it goes to a new document", () =>
	withBrowserPlay(({ memory }, browser) =>
		Effect.gen(function* () {
			const first = "https://first.example/"
			browser.openTab(first, true, "Today")
			yield* publish
			const view = viewOf(memory, first)
			const told = () =>
				memory.scripts.filter((each) => each.id === view && each.code.includes("bark-split-links-on"))
			expect(told()).toHaveLength(1)
			// The page follows a link of its own to a new document, whose script has not been told.
			if (view !== undefined) memory.emit({ _tag: "Commit", id: view, url: "https://second.example/" })
			yield* publish
			yield* publish
			expect(told()).toHaveLength(2)
		}),
	))

// Each pane a drop opens is a page that could drop the next at once: one pane a second in the window,
// whichever page asks.
it("opens one dropped link a second in the window, whichever of the split's pages drops it", () =>
	withBrowserPlay(({ memory }, browser) =>
		Effect.gen(function* () {
			const page = browser.openTab("https://page.example/", true, "Today")
			yield* publish
			const drop = (from: string, url: string) =>
				pageSays(memory, from, { _tag: "Drop", url, x: 995, y: 300, width: 1000, height: 600 })
			drop("https://page.example/", "https://first.example/")
			yield* publish
			const first = browser.state().tabs.find((tab) => tab.url === "https://first.example/")
			expect(browser.state().splits[0]?.tabs).toEqual([page, first?.id])
			// The new pane, and the page beside it, at once: neither opens one.
			drop("https://first.example/", "https://second.example/")
			drop("https://page.example/", "https://second.example/")
			yield* publish
			expect(browser.state().splits[0]?.tabs).toHaveLength(2)
			yield* TestClock.adjust(1_000)
			drop("https://first.example/", "https://second.example/")
			yield* publish
			expect(browser.state().splits[0]?.tabs).toHaveLength(3)
		}),
	))
