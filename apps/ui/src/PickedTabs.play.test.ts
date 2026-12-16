import type { TabId } from "@bark/protocol"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { TAB_DRAG } from "./SplitDrop.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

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

/** Pinned tabs `a` to `d`, in that order, with `a` on screen. */
const fourPinned = (browser: Parameters<Parameters<typeof withBrowserPlay>[0]>[1]) =>
	Effect.gen(function* () {
		const ids = ["a", "b", "c", "d"].map((name) =>
			browser.openTab(`https://${name}.example/`, true, "Today"),
		)
		ids.forEach((id, index) => browser.run({ _tag: "MovePinnedTab", id, folder: null, index }))
		browser.run({ _tag: "SelectTab", id: ids[0]! })
		yield* publish
		return ids as ReadonlyArray<TabId>
	})

const pinnedOrder = (browser: Parameters<Parameters<typeof withBrowserPlay>[0]>[1]) =>
	browser
		.state()
		.tabs.filter((tab) => tab.zone === "Pinned")
		.map((tab) => tab.id)

it("brings picks apart in Pinned together when they are dropped where the first one is", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const [a, b, c, d] = yield* fourPinned(browser)
			// a is open, so ⌘-clicking c picks a and c.
			yield* app.fire(button("c.example"), "click", { meta: true })
			yield* publish
			yield* app.fire(row(c!), "dragstart")
			yield* publish
			// The top quarter of a's row: before a, where the first pick already is.
			yield* app.drop(row(a!), { data: { [TAB_DRAG]: c! }, height: 40, y: 4 })
			yield* publish
			expect(pinnedOrder(browser)).toEqual([a, c, b, d])
		}),
	))

it("moves picks dropped on a Pinned tab beside it, and neither rings it nor makes a folder", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const [a, b, c, d] = yield* fourPinned(browser)
			yield* app.fire(button("b.example"), "click", { meta: true })
			yield* publish
			yield* app.fire(row(b!), "dragstart")
			yield* publish
			// Just above the middle of d's row: a single tab would fold into d here, picks go before it.
			yield* app.fire(row(d!), "dragover", { x: 20, y: 18, width: 240, height: 40 })
			yield* publish
			yield* app.expect(row(d!)).toHaveAttribute("class", /^(?!.*drop-onto).*drop-before/)
			yield* app.drop(row(d!), { data: { [TAB_DRAG]: b! }, height: 40, y: 18 })
			yield* publish
			expect(browser.state().folders).toEqual([])
			expect(pinnedOrder(browser)).toEqual([c, a, b, d])
			// Dropped on one of their own, they stay.
			yield* app.fire(row(b!), "dragstart")
			yield* publish
			yield* app.drop(row(a!), { data: { [TAB_DRAG]: b! }, height: 40, y: 18 })
			yield* publish
			expect(browser.state().folders).toEqual([])
			expect(pinnedOrder(browser)).toEqual([c, a, b, d])
		}),
	))

it("lets the picks go when a ⌘-clicked row cannot be picked, such as a split's tab", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const [a, b, c, d] = yield* fourPinned(browser)
			yield* app.fire(button("b.example"), "click", { meta: true })
			yield* publish
			yield* app.expect(row(b!)).toHaveAttribute("data-picked", "true")
			// c and d go into a split; c's part of the split row is ⌘-clicked.
			browser.run({ _tag: "SelectTab", id: c! })
			browser.run({ _tag: "SplitWithTab", id: d!, side: "Right" })
			yield* publish
			const split = browser.state().splits[0]
			expect(split?.tabs).toContain(c)
			const other = split!.tabs.find((id) => id !== browser.activeTabId())!
			yield* app.fire(Locator.attr("data-select-tab", other), "click", { meta: true })
			yield* publish
			expect(browser.activeTabId()).toBe(other)
			for (const id of [a, b]) yield* app.expect(row(id!)).toHaveAttribute("data-picked", false)
		}),
	))

it("archives picks without waking the sleeping ones on the way", () =>
	withBrowserPlay(({ app, play, memory }, browser) =>
		Effect.gen(function* () {
			const [a, b, c] = ["a", "b", "c"].map((name) =>
				browser.openTab(`https://${name}.example/`, true, "Pinned"),
			)
			// b and c closed: Pinned, but asleep, with no page.
			for (const id of [b!, c!]) {
				browser.run({ _tag: "SelectTab", id })
				browser.run({ _tag: "CloseTab", id })
			}
			browser.run({ _tag: "SelectTab", id: a! })
			const today = browser.openTab("https://today.example/", false, "Today")
			yield* publishUntil("b and c asleep", () =>
				browser
					.state()
					.tabs.filter((tab) => tab.id === b || tab.id === c)
					.every((tab) => tab.asleep),
			)
			// a is open, so ⌘-clicking b and c picks all three.
			yield* app.fire(button("b.example"), "click", { meta: true })
			yield* app.fire(button("c.example"), "click", { meta: true })
			yield* publish
			yield* app.fire(button("c.example"), "contextmenu", { x: 40, y: 120 })
			yield* publish
			const before = memory.commands.length
			yield* play.click(item("Archive Tabs"))
			yield* publish
			const created = memory.commands.slice(before).filter((cmd) => cmd.op === "create")
			expect(created).toEqual([])
			expect(browser.state().tabs.map((tab) => tab.id)).not.toEqual(expect.arrayContaining([a, b, c]))
			expect(browser.state().tabs.some((tab) => tab.id === today)).toBe(true)
		}),
	))

it("moves picks to another profile without waking the sleeping ones here", () =>
	withBrowserPlay(
		({ app, play, memory }, browser) =>
			Effect.gen(function* () {
				const first = browser.state().activeProfileId
				browser.runUserAction("NewProfile", "Ui")
				yield* publishUntil("the second profile", () => browser.state().profiles.length === 2)
				browser.run({ _tag: "CloseOverlay" })
				const second = browser.state().profiles.find((each) => each.id !== first)!
				browser.run({ _tag: "SelectProfile", id: first })
				const [a, b, c] = ["a", "b", "c"].map((name) =>
					browser.openTab(`https://${name}.example/`, true, "Pinned"),
				)
				const here = memory.commands.findLast((cmd) => cmd.op === "create")
				expect(here?.op).toBe("create")
				// b and c closed: Pinned, but asleep, with no page.
				for (const id of [b!, c!]) {
					browser.run({ _tag: "SelectTab", id })
					browser.run({ _tag: "CloseTab", id })
				}
				browser.run({ _tag: "SelectTab", id: a! })
				yield* publishUntil("b and c asleep", () =>
					browser
						.state()
						.tabs.filter((tab) => tab.id === b || tab.id === c)
						.every((tab) => tab.asleep),
				)
				// a is open, so ⌘-clicking b and c picks all three.
				yield* app.fire(button("b.example"), "click", { meta: true })
				yield* app.fire(button("c.example"), "click", { meta: true })
				yield* publish
				yield* app.fire(button("c.example"), "contextmenu", { x: 40, y: 120 })
				yield* publish
				const before = memory.commands.length
				yield* play.click(item("Move to"))
				yield* play.click(item(second.name))
				yield* publish
				// SAFETY: `here` was checked to be a create command above.
				const profile = (here as Extract<typeof here, { op: "create" }>).profile
				const woken = memory.commands
					.slice(before)
					.filter((cmd) => cmd.op === "create" && cmd.profile === profile)
				expect(woken).toEqual([])
				const there = browser.state().profiles.find((each) => each.id === second.id)?.tabs ?? []
				expect(there.map((tab) => tab.url).filter((url) => /[abc]\.example/.test(url))).toHaveLength(
					3,
				)
				expect(browser.state().activeProfileId).toBe(first)
				expect(browser.state().tabs.map((tab) => tab.id)).not.toContain(a)
			}),
		"Memory",
		// Moving to another profile may ask first; the answer is Move.
		{ desktop: { ask: () => Effect.succeed(0) } },
	))

/** The labels of the open menu's rows, and whether each can be chosen. */
const menuRows = (browser: Parameters<Parameters<typeof withBrowserPlay>[0]>[1]) =>
	(browser.state().menu?.items ?? []).flatMap((row) =>
		row._tag === "Action" || row._tag === "Submenu" ? [[row.label, row.enabled] as const] : [],
	)

it("duplicates and moves picks in their order, splits at most four, and only picks of one zone", () =>
	withBrowserPlay(
		({ app, play }, browser) =>
			Effect.gen(function* () {
				const first = browser.state().activeProfileId
				browser.runUserAction("NewProfile", "Ui")
				yield* publishUntil("the second profile", () => browser.state().profiles.length === 2)
				browser.run({ _tag: "CloseOverlay" })
				const second = browser.state().profiles.find((each) => each.id !== first)!
				browser.run({ _tag: "SelectProfile", id: first })
				const names = ["a", "b", "c", "d", "e"]
				const ids = names.map((name) => browser.openTab(`https://${name}.example/`, true, "Today"))
				yield* publish
				const urls = () =>
					browser
						.state()
						.tabs.filter((tab) => tab.zone === "Today")
						.map((tab) => tab.url.replace(/^https:\/\/|\.example\/$/g, ""))
				const menuOn = (name: string) =>
					app.fire(button(name), "contextmenu", { x: 40, y: 120 }).pipe(Effect.andThen(publish))
				// e is open and on top; ⇧-click a picks all five.
				yield* app.fire(button("a.example"), "click", { shift: true })
				yield* publish
				yield* menuOn("a.example")
				expect(menuRows(browser)).toContainEqual(["Open in Split View", false])
				yield* play.keydown("document", "Escape")
				yield* publish

				// Two picks: Duplicate keeps their order at the top of Today.
				yield* app.fire(button("d.example"), "click")
				yield* app.fire(button("b.example"), "click", { meta: true })
				yield* publish
				yield* menuOn("b.example")
				expect(menuRows(browser)).toContainEqual(["Open in Split View", true])
				yield* play.click(item("Duplicate"))
				yield* publish
				expect(urls().slice(0, 2)).toEqual(["d", "b"])

				// A Pinned pick with a Today one: no split, which would pin the Today one.
				browser.run({ _tag: "MovePinnedTab", id: ids[0]!, folder: null, index: 0 })
				yield* publish
				yield* app.fire(button("a.example"), "click")
				yield* app.fire(button("c.example"), "click", { meta: true })
				yield* publish
				yield* menuOn("c.example")
				expect(menuRows(browser).map(([label]) => label)).not.toContain("Open in Split View")

				// Moved to the other profile, they keep their order there too, and are gone here.
				yield* play.click(item("Move to"))
				yield* play.click(item(second.name))
				// Asked first, as every move into another profile is, and answered Move.
				yield* publishUntil("the moved picks", () =>
					(browser.state().profiles.find((each) => each.id === second.id)?.tabs ?? []).some(
						(tab) => tab.url === "https://c.example/",
					),
				)
				const there = browser.state().profiles.find((each) => each.id === second.id)?.tabs ?? []
				expect(there.map((tab) => tab.url).filter((url) => /[ac]\.example/.test(url))).toEqual([
					"https://a.example/",
					"https://c.example/",
				])
				expect(browser.state().tabs.map((tab) => tab.id)).not.toEqual(
					expect.arrayContaining([ids[0], ids[2]]),
				)
			}),
		"Memory",
		{ desktop: { ask: () => Effect.succeed(0) } },
	))
