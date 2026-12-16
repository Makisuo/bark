import { TestClock } from "effect/testing"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { CONTENT_INSET, FLOATING_BESIDE_WAIT_MS, FLOATING_RELEASE_WAIT_MS, pageTopOf } from "@bark/protocol"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { publish, withBrowserPlay } from "./test-browser-play.ts"

const button = (name: string) => HtmlLocator.role("button", { name })
/** The part whose classes include `name`. */
const classed = (name: string): Locator.Locator => ({
	description: "." + name,
	all: (root) =>
		Locator.elements(root).filter((node) => node.attrs?.class?.split(" ").includes(name) === true),
})
const zone = classed
const sidebar = Locator.tag("aside")

/** Hides the sidebar with its own control, as ⌘S does, and lets the slide settle. */
const hideSidebar = (app: Parameters<Parameters<typeof withBrowserPlay>[0]>[0]["app"]) =>
	Effect.gen(function* () {
		yield* app.click(button("Hide Sidebar"))
		yield* TestClock.adjust(400)
		yield* publish
	})

it("brings the hidden sidebar out over the page once the pointer rests at the window's edge", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			yield* hideSidebar(app)
			expect(browser.state().sidebarVisible).toBe(false)
			yield* app.expect(sidebar).toHaveAttribute("class", "sidebar")
			yield* app.fire(zone("edge-window"), "mouseenter", { x: 300, y: 200 })
			yield* app.fire(zone("edge-strip"), "mouseenter", { x: 2, y: 200 })
			yield* TestClock.adjust(80)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(false)
			yield* TestClock.adjust(60)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(true)
			expect(browser.state().sidebarVisible).toBe(false)
			yield* app.expect(sidebar).toHaveAttribute("class", "sidebar floating")
			yield* app.expect(zone("edge-slack")).toExist()
		}),
	))

it("shows nothing when the pointer only brushes the edge", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			yield* hideSidebar(app)
			yield* app.fire(zone("edge-strip"), "mouseenter", { x: 2, y: 200 })
			yield* TestClock.adjust(80)
			yield* app.fire(zone("edge-strip"), "mouseleave", { x: 40, y: 200 })
			yield* TestClock.adjust(500)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(false)
		}),
	))

it("brings the sidebar out when the pointer leaves through the window's edge, not through its top", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			yield* hideSidebar(app)
			yield* app.fire(zone("edge-window"), "mouseenter", { x: 300, y: 200 })
			yield* app.fire(zone("edge-window"), "mouseleave", { x: 300, y: 0 })
			yield* TestClock.adjust(500)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(false)
			yield* app.fire(zone("edge-window"), "mouseenter", { x: 300, y: 200 })
			yield* app.fire(zone("edge-window"), "mouseleave", { x: 0, y: 200 })
			yield* TestClock.adjust(140)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(true)
		}),
	))

it("slides the sidebar away once the pointer is well past it, and keeps it while the pointer is near", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			yield* hideSidebar(app)
			yield* app.fire(zone("edge-strip"), "mouseenter", { x: 2, y: 200 })
			yield* TestClock.adjust(140)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(true)
			yield* app.fire(zone("edge-strip"), "mouseleave", { x: 100, y: 200 })
			yield* app.fire(sidebar, "mouseenter", { x: 100, y: 200 })
			yield* app.fire(sidebar, "mouseleave", { x: 300, y: 200 })
			yield* app.fire(zone("edge-slack"), "mouseenter", { x: 300, y: 200 })
			yield* TestClock.adjust(500)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(true)
			yield* app.fire(zone("edge-slack"), "mouseleave", { x: 600, y: 200 })
			yield* TestClock.adjust(200)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(false)
			yield* app.expect(zone("edge-slack")).toBeAbsent()
		}),
	))

it("slides the sidebar away when the pointer leaves the strip straight for the page as it comes out", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			yield* hideSidebar(app)
			yield* app.fire(zone("edge-strip"), "mouseenter", { x: 2, y: 200 })
			yield* TestClock.adjust(140)
			// Gone before the sidebar, or the slack, could hear it.
			yield* app.fire(zone("edge-strip"), "mouseleave", { x: 600, y: 200 })
			yield* TestClock.adjust(200)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(false)
		}),
	))

it("keeps the sidebar out while a surface opened from it is up", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			yield* hideSidebar(app)
			yield* app.fire(zone("edge-strip"), "mouseenter", { x: 2, y: 200 })
			yield* TestClock.adjust(140)
			yield* publish
			yield* app.click(button("Downloads"))
			yield* publish
			expect(browser.state().overlay).not.toBeNull()
			yield* app.fire(sidebar, "mouseleave", { x: 600, y: 200 })
			yield* TestClock.adjust(500)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(true)
			yield* app.click(button("Downloads"))
			yield* TestClock.adjust(500)
			yield* publish
			expect(browser.state().overlay).toBeNull()
			// It waits a moment for the pointer, which the surface had, to turn up over it again.
			expect(browser.state().sidebarFloating).toBe(true)
			yield* TestClock.adjust(FLOATING_RELEASE_WAIT_MS)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(false)
		}),
	))

it("keeps the sidebar out under a still pointer when a menu opened from it closes", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			yield* hideSidebar(app)
			yield* app.fire(zone("edge-window"), "mouseenter", { x: 300, y: 200 })
			yield* app.fire(zone("edge-strip"), "mouseenter", { x: 2, y: 200 })
			yield* TestClock.adjust(140)
			yield* publish
			yield* app.fire(sidebar, "mouseenter", { x: 150, y: 200 })
			yield* app.click(button("Downloads"))
			yield* publish
			expect(browser.state().overlay).not.toBeNull()
			// The surface takes the pointer over the sidebar: Rune's view hears it leave the window there.
			yield* app.fire(sidebar, "mouseleave", { x: 150, y: 200 })
			yield* app.fire(zone("edge-window"), "mouseleave", { x: 150, y: 200 })
			yield* app.click(button("Downloads"))
			yield* publish
			expect(browser.state().overlay).toBeNull()
			// Closed with the pointer still where it was: no move, nothing heard, and it stays.
			yield* TestClock.adjust(FLOATING_RELEASE_WAIT_MS * 4)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(true)
			// Moved off over the page, Rune hears it come back into the window there, and it goes.
			yield* app.fire(zone("edge-window"), "mouseenter", { x: 700, y: 200 })
			yield* TestClock.adjust(200)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(false)
		}),
	))

it("lets the sidebar go a while after the pointer left through the window's edge for good", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			yield* hideSidebar(app)
			// Bark on the right half of the screen, an editor on the left: the pointer passes out through the edge.
			yield* app.fire(zone("edge-window"), "mouseenter", { x: 300, y: 200 })
			yield* app.fire(zone("edge-window"), "mouseleave", { x: 0, y: 200 })
			yield* TestClock.adjust(140)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(true)
			yield* TestClock.adjust(FLOATING_BESIDE_WAIT_MS)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(false)
			// Out over the page, then gone through the edge.
			yield* app.fire(zone("edge-window"), "mouseenter", { x: 300, y: 200 })
			yield* app.fire(zone("edge-strip"), "mouseenter", { x: 2, y: 200 })
			yield* TestClock.adjust(140)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(true)
			yield* app.fire(zone("edge-window"), "mouseleave", { x: 2, y: 200 })
			yield* TestClock.adjust(FLOATING_BESIDE_WAIT_MS + 200)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(false)
		}),
	))

it("lets the sidebar go when the window stops being key, and brings nothing out in one that isn't", () =>
	withBrowserPlay(({ app, memory }, browser) =>
		Effect.gen(function* () {
			yield* hideSidebar(app)
			const win = memory.commands.find((c) => c.op === "window")!
			memory.emit({ _tag: "Key", id: win.id, active: true })
			yield* publish
			expect(browser.state().windowKey).toBe(true)
			yield* app.fire(zone("edge-strip"), "mouseenter", { x: 2, y: 200 })
			yield* TestClock.adjust(140)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(true)
			// Another app clicked.
			memory.emit({ _tag: "Key", id: win.id, active: false })
			yield* publish
			yield* TestClock.adjust(200)
			yield* publish
			expect(browser.state().windowKey).toBe(false)
			expect(browser.state().sidebarFloating).toBe(false)
			// Rune's view hears the pointer over the inactive window all the same.
			yield* app.fire(zone("edge-strip"), "mouseleave", { x: 40, y: 200 })
			yield* app.fire(zone("edge-strip"), "mouseenter", { x: 2, y: 200 })
			yield* TestClock.adjust(500)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(false)
		}),
	))

it("doesn't bring the sidebar out over a page in its own full screen, and takes it in as one goes full screen", () =>
	withBrowserPlay(({ app, memory }, browser) =>
		Effect.gen(function* () {
			browser.openTab("https://video.example/", true, "Today")
			yield* publish
			yield* hideSidebar(app)
			const page = memory.commands.find(
				(c) => c.op === "navigate" && c.url === "https://video.example/",
			)!
			yield* app.fire(zone("edge-strip"), "mouseenter", { x: 2, y: 200 })
			yield* TestClock.adjust(140)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(true)
			// The video goes full screen with the sidebar out: the sidebar goes, and the page is cut no more.
			memory.emit({ _tag: "FullScreen", id: page.id, value: true })
			yield* publish
			expect(browser.state().pageFullScreen).toBe(true)
			expect(browser.state().sidebarFloating).toBe(false)
			const covers = memory.commands.filter((c) => c.op === "floatingSidebar")
			expect(covers.at(-1)).toMatchObject({ cover: null })
			// The edge brings nothing out over it.
			yield* app.expect(zone("edge-strip")).toBeAbsent()
			yield* TestClock.adjust(500)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(false)
			expect(memory.commands.filter((c) => c.op === "floatingSidebar")).toHaveLength(covers.length)
			// Out of its full screen, the edge works again.
			memory.emit({ _tag: "FullScreen", id: page.id, value: false })
			yield* publish
			expect(browser.state().pageFullScreen).toBe(false)
			yield* app.fire(zone("edge-strip"), "mouseenter", { x: 2, y: 200 })
			yield* TestClock.adjust(140)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(true)
		}),
	))

it("docks the floating sidebar when it is shown again", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			yield* hideSidebar(app)
			yield* app.fire(zone("edge-strip"), "mouseenter", { x: 2, y: 200 })
			yield* TestClock.adjust(140)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(true)
			yield* app.click(button("Show Sidebar"))
			yield* TestClock.adjust(400)
			yield* publish
			expect(browser.state().sidebarVisible).toBe(true)
			expect(browser.state().sidebarFloating).toBe(false)
			yield* app.expect(zone("edge-strip")).toBeAbsent()
		}),
	))

it("fills the full screen with the page, square, while the sidebar is hidden, and the edge still brings it out", () =>
	withBrowserPlay(({ app, memory }, browser) =>
		Effect.gen(function* () {
			browser.openTab("https://square.example/", true, "Today")
			yield* publish
			yield* hideSidebar(app)
			const win = memory.commands.find((c) => c.op === "window")!
			const since = (mark: number) => memory.commands.slice(mark)
			let mark = memory.commands.length
			memory.emit({ _tag: "FullScreen", id: win.id, value: true })
			yield* publish
			const page = memory.commands.find(
				(c) => c.op === "navigate" && c.url === "https://square.example/",
			)!.id
			// Square: its corners go, however many layouts that takes.
			const corners = () => since(mark).filter((c) => c.op === "radius" && c.id === page)
			expect(corners().at(-1)).toMatchObject({ value: 0 })
			const placed = () =>
				since(mark)
					.filter((c) => c.op === "bounds" && c.id === page)
					.at(-1)
			// To the screen's edges, under the top bar where the platform puts the address there.
			const top =
				pageTopOf(browser.state().addressBar) === CONTENT_INSET
					? 0
					: pageTopOf(browser.state().addressBar)
			expect(placed()).toMatchObject({ rect: { x: 0, y: top, width: 1440, height: 900 - top } })
			yield* app.fire(zone("edge-strip"), "mouseenter", { x: 2, y: 200 })
			yield* TestClock.adjust(140)
			yield* publish
			expect(browser.state().sidebarFloating).toBe(true)
			mark = memory.commands.length
			memory.emit({ _tag: "FullScreen", id: win.id, value: false })
			yield* publish
			expect(corners().at(-1)).toMatchObject({ value: 10 })
			expect(placed()).toMatchObject({
				rect: { x: CONTENT_INSET, y: pageTopOf(browser.state().addressBar) },
			})
		}),
	))
