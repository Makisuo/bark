import type { TabId } from "@bark/protocol"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { TAB_DRAG } from "./SplitDrop.ts"
import { publish, withBrowserPlay } from "./test-browser-play.ts"

const button = (name: string) => HtmlLocator.role("button", { name })
const row = (id: TabId) => Locator.attr("data-tab", id)
const item = (name: string | RegExp) => HtmlLocator.role("menuitem", { name })

it("picks tabs with ⌘- and ⇧-click, and lets them go with Escape and a plain click", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const a = browser.openTab("https://a.example/", true, "Today")
			const b = browser.openTab("https://b.example/", true, "Today")
			const c = browser.openTab("https://c.example/", true, "Today")
			const d = browser.openTab("https://d.example/", true, "Today")
			yield* publish
			// Today lists the newest first: d (open), c, b, a.
			yield* app.fire(button("b.example"), "click", { meta: true })
			yield* publish
			// As in Finder, the open tab is picked with the first ⌘-clicked one, and nothing else is selected.
			for (const id of [d, b]) yield* app.expect(row(id)).toHaveAttribute("data-picked", "true")
			for (const id of [c, a]) yield* app.expect(row(id)).toHaveAttribute("data-picked", false)
			expect(browser.activeTabId()).toBe(d)

			yield* app.fire(button("a.example"), "click", { shift: true })
			yield* publish
			for (const id of [d, b, a]) yield* app.expect(row(id)).toHaveAttribute("data-picked", "true")
			yield* app.fire(button("b.example"), "click", { meta: true })
			yield* publish
			yield* app.expect(row(b)).toHaveAttribute("data-picked", false)

			yield* app.keydown("document", "Escape")
			for (const id of [a, b, c, d]) yield* app.expect(row(id)).toHaveAttribute("data-picked", false)

			yield* app.fire(button("c.example"), "click", { meta: true })
			yield* app.expect(row(c)).toHaveAttribute("data-picked", "true")
			yield* app.click(button("a.example"))
			for (const id of [a, b, c, d]) yield* app.expect(row(id)).toHaveAttribute("data-picked", false)
		}),
	))

it("drags picked tabs together into Pinned, in the sidebar's order", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const a = browser.openTab("https://a.example/", true, "Today")
			const b = browser.openTab("https://b.example/", true, "Today")
			const c = browser.openTab("https://c.example/", true, "Today")
			yield* publish
			yield* app.fire(button("a.example"), "click", { meta: true })
			yield* publish
			yield* app.fire(row(a), "dragstart")
			yield* publish
			yield* app.drop(Locator.text("Drop here to pin"), { data: { [TAB_DRAG]: a } })
			yield* publish
			const zones = browser
				.state()
				.tabs.filter((tab) => [a, b, c].includes(tab.id))
				.map((tab) => [tab.id, tab.zone])
			expect(zones).toEqual([
				[c, "Pinned"],
				[a, "Pinned"],
				[b, "Today"],
			])
			// The picks are still rows of the list, and stay picked.
			yield* app.expect(row(a)).toHaveAttribute("data-picked", "true")
		}),
	))

it("opens one menu for the picks: Copy Links, New Folder, Split View and Archive act on them all", () =>
	withBrowserPlay(({ app, play, memory }, browser) =>
		Effect.gen(function* () {
			const a = browser.openTab("https://a.example/", true, "Today")
			const b = browser.openTab("https://b.example/", true, "Today")
			const c = browser.openTab("https://c.example/", true, "Today")
			const d = browser.openTab("https://d.example/", true, "Today")
			yield* publish
			const menuOn = (name: string) =>
				app.fire(button(name), "contextmenu", { x: 40, y: 120 }).pipe(Effect.andThen(publish))

			yield* app.fire(button("b.example"), "click", { meta: true })
			yield* publish
			yield* menuOn("b.example")
			yield* play.expect(item("Copy Links")).toExist()
			yield* play.expect(item("Duplicate")).toExist()
			yield* play.expect(item("New Folder with 2 Items")).toExist()
			yield* play.expect(item("Archive Tabs")).toExist()
			// The one tab's rows are not there.
			yield* play.expect(item("Pin Tab")).toBeAbsent()
			yield* play.click(item("Copy Links"))
			yield* publish
			const copied = memory.commands.flatMap((cmd) => (cmd.op === "clipboard" ? [cmd.value] : []))
			expect(copied).toEqual(["https://d.example/\nhttps://b.example/"])

			yield* menuOn("d.example")
			yield* play.click(item("Open in Split View"))
			yield* publish
			expect(browser.state().splits[0]?.tabs).toEqual([d, b])
			// A split's row draws no picks: they are let go.
			yield* menuOn("c.example")
			yield* play.expect(item("Pin Tab")).toExist()
			yield* play.keydown("document", "Escape")
			yield* publish

			yield* app.fire(button("c.example"), "click", { meta: true })
			yield* app.fire(button("a.example"), "click", { shift: true })
			yield* publish
			yield* menuOn("a.example")
			yield* play.click(item("New Folder with 2 Items"))
			yield* publish
			const folder = browser.state().folders[0]
			expect(folder?.name).toBeDefined()
			expect(
				browser
					.state()
					.tabs.filter((tab) => tab.folder === folder?.id)
					.map((tab) => tab.id),
			).toEqual([c, a])
			yield* app.keydown(Locator.attr("aria-label", "Folder Name"), "Enter")
			yield* publish

			yield* menuOn("a.example")
			yield* play.click(item("Archive Tabs"))
			yield* publish
			const left = browser.state().tabs.map((tab) => tab.id)
			expect(left).not.toContain(a)
			expect(left).not.toContain(c)
			expect(left).toEqual(expect.arrayContaining([b, d]))
		}),
	))
