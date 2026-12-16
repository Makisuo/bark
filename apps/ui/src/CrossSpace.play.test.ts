import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import type { Browser } from "../../shell/src/browser.ts"
import { EDGE_HOLD_MS } from "./space-switch.ts"
import { TAB_DRAG } from "./SplitDrop.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

/** What the shell asks with `desktop.ask`, as much of it as these tests read. */
interface MessageBox {
	readonly message: string
	readonly detail?: string
	readonly buttons?: ReadonlyArray<string>
}

const button = (name: string) => HtmlLocator.role("button", { name })
/** A profile's icon in the bottom bar (its pane's header has its name too). */
const icon = (name: string) => Locator.inside(Locator.attr("aria-label", "Profiles"), button(name))
const row = (id: string) => Locator.attr("data-tab", id)

/** A second profile, made and left, so the first is on screen with the second beside it. */
const twoProfiles = (browser: Browser["Service"]) =>
	Effect.gen(function* () {
		const first = browser.state().activeProfileId
		browser.runUserAction("NewProfile", "Ui")
		yield* publishUntil("the second profile", () => browser.state().profiles.length === 2)
		browser.run({ _tag: "CloseOverlay" })
		const second = browser.state().profiles.find((each) => each.id !== first)!
		browser.run({ _tag: "SelectProfile", id: first })
		yield* publish
		return { first, second }
	})

/** Answers every question with `answer`, keeping what was asked. */
const answering = (answer: number, asked: Array<MessageBox>) => ({
	ask: (_: unknown, box: MessageBox) => Effect.sync(() => (asked.push(box), answer)),
})

/** The addresses of a profile's tabs: the state's own for the profile on screen. */
const tabsOf = (browser: Browser["Service"], profile: string) => {
	const state = browser.state()
	const tabs =
		state.activeProfileId === profile
			? state.tabs
			: (state.profiles.find((each) => each.id === profile)?.tabs ?? [])
	return tabs.map((tab) => tab.url)
}

it("moves a dragged tab to another profile dropped on its icon, after asking, and goes there", () => {
	const asked: Array<MessageBox> = []
	return withBrowserPlay(
		({ app }, browser) =>
			Effect.gen(function* () {
				const { second } = yield* twoProfiles(browser)
				const id = browser.openTab("https://mail.example/", true, "Today")
				yield* publish
				yield* app.fire(row(id), "dragstart")
				yield* publish
				const target = icon(second.name)
				yield* app.fire(target, "dragover")
				yield* app.expect(target).toHaveAttribute("class", /drop-into/)
				yield* app.drop(target, { data: { [TAB_DRAG]: id } })
				yield* publishUntil("the moved tab", () =>
					tabsOf(browser, second.id).includes("https://mail.example/"),
				)
				expect(asked.map((box) => [box.message, box.buttons])).toEqual([
					[`Move “mail.example” to ${second.name}?`, ["Move", "Cancel"]],
				])
				expect(asked[0]?.detail).toMatch(/sign-ins/)
				expect(browser.state().tabs.some((tab) => tab.id === id)).toBe(false)
				expect(browser.state().activeProfileId).toBe(second.id)
				expect(browser.state().closedTabs).toBe(0)
				yield* app.expect(button("mail.example")).toHaveAttribute("aria-current", "page")
			}),
		"Memory",
		{ desktop: answering(0, asked) },
	)
})

it("keeps the tab where it was when the move to another profile is cancelled", () => {
	const asked: Array<MessageBox> = []
	return withBrowserPlay(
		({ app }, browser) =>
			Effect.gen(function* () {
				const { first, second } = yield* twoProfiles(browser)
				const id = browser.openTab("https://bank.example/", true, "Today")
				yield* publish
				yield* app.fire(row(id), "dragstart")
				yield* app.drop(icon(second.name), { data: { [TAB_DRAG]: id } })
				yield* publish
				expect(asked).toHaveLength(1)
				expect(browser.state().activeProfileId).toBe(first)
				expect(browser.state().tabs.some((tab) => tab.id === id)).toBe(true)
				expect(tabsOf(browser, second.id)).not.toContain("https://bank.example/")
			}),
		"Memory",
		{ desktop: answering(1, asked) },
	)
})

it("goes over to the next profile while a dragged tab is held at the sidebar's edge, and lands it there", () => {
	const asked: Array<MessageBox> = []
	return withBrowserPlay(
		({ app }, browser) =>
			Effect.gen(function* () {
				const { first, second } = yield* twoProfiles(browser)
				const a = browser.openTab("https://a.example/", true, "Today")
				const b = browser.openTab("https://b.example/", true, "Today")
				yield* publish
				// Both picked, so both go.
				yield* app.fire(button("a.example"), "click", { meta: true })
				yield* app.fire(row(a), "dragstart")
				yield* publish
				const next = Locator.attr("data-edge", "Next")
				const previous = Locator.attr("data-edge", "Previous")
				// Passing over the edge on the way elsewhere does nothing.
				yield* app.fire(next, "dragover")
				yield* TestClock.adjust(EDGE_HOLD_MS - 100)
				yield* app.fire(button("b.example"), "dragover", { y: 2, height: 30 })
				yield* TestClock.adjust(200)
				yield* publish
				expect(browser.state().activeProfileId).toBe(first)

				yield* app.fire(next, "dragover")
				yield* TestClock.adjust(EDGE_HOLD_MS)
				yield* publish
				expect(browser.state().activeProfileId).toBe(second.id)
				// Past the last profile there is nowhere to go.
				yield* TestClock.adjust(EDGE_HOLD_MS)
				yield* publish
				expect(browser.state().activeProfileId).toBe(second.id)
				// The last profile has no edge to page on past it, only the one back.
				yield* app.expect(previous).toExist()
				yield* app.expect(next).toBeAbsent()
				yield* app.expect(previous).toHaveAttribute("class", /^sidebar-edge-drop previous/)

				yield* app.drop(previous, { data: { [TAB_DRAG]: a } })
				yield* publishUntil("the moved tabs", () =>
					tabsOf(browser, second.id).includes("https://a.example/"),
				)
				expect(asked.map((box) => box.message)).toEqual([`Move 2 tabs to ${second.name}?`])
				expect(tabsOf(browser, second.id)).toEqual(
					expect.arrayContaining(["https://b.example/", "https://a.example/"]),
				)
				expect(tabsOf(browser, first).filter((url) => /[ab]\.example/.test(url))).toEqual([])
				expect(browser.state().tabs.map((tab) => tab.id)).not.toContain(b)
			}),
		"Memory",
		{ desktop: answering(0, asked) },
	)
})

it("lights only an icon a dragged tab can go to, and lets it go dark over the profile's own", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const { first, second } = yield* twoProfiles(browser)
			const own = browser.state().profiles.find((each) => each.id === first)!.name
			const id = browser.openTab("https://mail.example/", true, "Today")
			yield* publish
			yield* app.fire(row(id), "dragstart")
			yield* publish
			yield* app.fire(icon(second.name), "dragover")
			yield* publish
			yield* app.expect(icon(second.name)).toHaveAttribute("class", /drop-into/)
			yield* app.fire(icon(own), "dragover")
			yield* publish
			yield* app.expect(icon(second.name)).toHaveAttribute("class", /^((?!drop-into).)*$/)
		}),
	))

it("keeps the icon of the profile a tab came from dark once the drag goes over, and lands it beside a Pinned tab there rather than folding", () =>
	withBrowserPlay(({ app }, browser) =>
		Effect.gen(function* () {
			const { first, second } = yield* twoProfiles(browser)
			const own = browser.state().profiles.find((each) => each.id === first)!.name
			browser.run({ _tag: "SelectProfile", id: second.id })
			const there = browser.openTab("https://there.example/", true, "Pinned")
			browser.run({ _tag: "SelectProfile", id: first })
			const id = browser.openTab("https://mail.example/", true, "Today")
			yield* publish
			yield* app.fire(row(id), "dragstart")
			yield* app.fire(Locator.attr("data-edge", "Next"), "dragover")
			yield* TestClock.adjust(EDGE_HOLD_MS)
			yield* publish
			expect(browser.state().activeProfileId).toBe(second.id)
			yield* app.fire(icon(own), "dragover")
			yield* publish
			yield* app.expect(icon(own)).toHaveAttribute("class", /^((?!drop-into).)*$/)
			// Held over the middle of one of this profile's Pinned tabs, it goes beside it, not into a folder.
			yield* app.fire(row(there), "dragover", { x: 20, y: 18, width: 240, height: 40 })
			yield* publish
			yield* app.expect(row(there)).toHaveAttribute("class", /^(?!.*drop-onto).*drop-before/)
		}),
	))

it("keeps the dragged row, and so the drag, however many profiles a held edge pages across", () => {
	const asked: Array<MessageBox> = []
	return withBrowserPlay(
		({ app }, browser) =>
			Effect.gen(function* () {
				const { first } = yield* twoProfiles(browser)
				browser.runUserAction("NewProfile", "Ui")
				yield* publishUntil("the third profile", () => browser.state().profiles.length === 3)
				browser.run({ _tag: "CloseOverlay" })
				const third = browser.state().profiles[2]!
				browser.run({ _tag: "SelectProfile", id: first })
				const id = browser.openTab("https://far.example/", true, "Today")
				yield* publish
				yield* app.fire(row(id), "dragstart")
				yield* app.fire(Locator.attr("data-edge", "Next"), "dragover")
				yield* TestClock.adjust(EDGE_HOLD_MS)
				yield* publish
				yield* TestClock.adjust(EDGE_HOLD_MS)
				yield* publish
				expect(browser.state().activeProfileId).toBe(third.id)
				// Two profiles away, the row the drag started on is still there to carry it.
				yield* app.expect(row(id)).toExist()
				yield* app.drop(Locator.attr("data-edge", "Previous"), { data: { [TAB_DRAG]: id } })
				yield* publishUntil("the moved tab", () =>
					tabsOf(browser, third.id).includes("https://far.example/"),
				)
				expect(asked.map((box) => box.message)).toEqual([`Move “far.example” to ${third.name}?`])
			}),
		"Memory",
		{ desktop: answering(0, asked) },
	)
})

it("leaves a tab dropped on the edge before the drag goes over where it was, Pinned and named", () => {
	const asked: Array<MessageBox> = []
	return withBrowserPlay(
		({ app }, browser) =>
			Effect.gen(function* () {
				const { first } = yield* twoProfiles(browser)
				const id = browser.openTab("https://kept.example/", true, "Pinned")
				browser.run({ _tag: "RenameTab", id, name: "Kept" })
				yield* publish
				const before = browser.state().tabs.find((tab) => tab.id === id)
				yield* app.fire(row(id), "dragstart")
				const next = Locator.attr("data-edge", "Next")
				yield* app.fire(next, "dragover")
				// Let go before the hold goes over.
				yield* TestClock.adjust(EDGE_HOLD_MS - 100)
				yield* app.drop(next, { data: { [TAB_DRAG]: id } })
				// The strip takes the drop and does nothing with it.
				yield* app.expectIgnored()
				yield* app.fire(row(id), "dragend", { dropped: true })
				yield* publish
				expect(browser.state().activeProfileId).toBe(first)
				expect(browser.state().tabs.find((tab) => tab.id === id)).toMatchObject({
					zone: "Pinned",
					name: "Kept",
					folder: before?.folder ?? null,
				})
				expect(asked).toEqual([])
			}),
		"Memory",
		{ desktop: answering(0, asked) },
	)
})

it("pins a tab dropped in another profile's Pinned there, asking once, even if the profile changes meanwhile", () => {
	const asked: Array<MessageBox> = []
	let ask: (box: MessageBox) => number = () => 0
	return withBrowserPlay(
		({ app }, browser) =>
			Effect.gen(function* () {
				const { first, second } = yield* twoProfiles(browser)
				browser.run({ _tag: "SelectProfile", id: second.id })
				const there = browser.openTab("https://there.example/", true, "Pinned")
				browser.run({ _tag: "SelectProfile", id: first })
				const id = browser.openTab("https://going.example/", true, "Today")
				yield* publish
				// Answered once the person has gone back to the first profile.
				ask = () => (browser.run({ _tag: "SelectProfile", id: first }), 0)
				yield* app.fire(row(id), "dragstart")
				yield* app.fire(Locator.attr("data-edge", "Next"), "dragover")
				yield* TestClock.adjust(EDGE_HOLD_MS)
				yield* publish
				expect(browser.state().activeProfileId).toBe(second.id)
				yield* app.drop(row(there), { data: { [TAB_DRAG]: id }, height: 40, y: 34 })
				yield* publishUntil("the pinned move", () =>
					(browser.state().profiles.find((each) => each.id === second.id)?.tabs ?? []).some(
						(tab) => tab.url === "https://going.example/" && tab.zone === "Pinned",
					),
				)
				expect(asked).toHaveLength(1)
				expect(browser.state().tabs.some((tab) => tab.id === id)).toBe(false)
			}),
		"Memory",
		{ desktop: { ask: (_: unknown, box: MessageBox) => Effect.sync(() => (asked.push(box), ask(box))) } },
	)
})

it("moves nothing when the tab closes while the question is up, nor into or out of the Private profile", () => {
	const asked: Array<MessageBox> = []
	let ask: () => Effect.Effect<number> = () => Effect.succeed(0)
	return withBrowserPlay(
		(_, browser) =>
			Effect.gen(function* () {
				const { first, second } = yield* twoProfiles(browser)
				const id = browser.openTab("https://closing.example/", true, "Today")
				yield* publish
				// Closed while the question is up, and gone before it is answered.
				ask = () =>
					Effect.sync(() => browser.run({ _tag: "CloseTab", id })).pipe(
						Effect.andThen(Effect.sleep("50 millis")),
						Effect.as(0),
					)
				browser.run({ _tag: "MoveTabsToProfile", ids: [id], profile: second.id })
				yield* publishUntil(
					"the tab closed",
					() => !browser.state().tabs.some((tab) => tab.id === id),
				)
				yield* TestClock.adjust("50 millis")
				yield* publish
				expect(asked).toHaveLength(1)
				expect(tabsOf(browser, second.id)).not.toContain("https://closing.example/")

				// The Private profile: nothing in, nothing out, and nothing asked.
				ask = () => Effect.succeed(0)
				const kept = browser.openTab("https://kept.example/", true, "Today")
				browser.runUserAction("NewPrivateProfile", "Ui")
				yield* publishUntil("the Private profile", () =>
					browser.state().profiles.some((each) => each.private),
				)
				const secret = browser.state().profiles.find((each) => each.private)!
				const hidden = browser.openTab("https://hidden.example/", true, "Today")
				yield* publish
				browser.run({ _tag: "MoveTabsToProfile", ids: [hidden], profile: first })
				browser.run({ _tag: "MoveTabsToProfile", ids: [kept], profile: secret.id })
				yield* publish
				expect(asked).toHaveLength(1)
				expect(tabsOf(browser, first)).not.toContain("https://hidden.example/")
				expect(tabsOf(browser, secret.id)).not.toContain("https://kept.example/")
			}),
		"Memory",
		{
			desktop: {
				ask: (_: unknown, box: MessageBox) =>
					Effect.sync(() => asked.push(box)).pipe(Effect.andThen(ask())),
			},
		},
	)
})

it("moves nothing into a profile deleted while the question is up", () => {
	const asked: Array<MessageBox> = []
	return withBrowserPlay(
		({ play }, browser) =>
			Effect.gen(function* () {
				const { first, second } = yield* twoProfiles(browser)
				const id = browser.openTab("https://staying.example/", true, "Today")
				yield* publish
				browser.run({ _tag: "MoveTabsToProfile", ids: [id], profile: second.id })
				yield* publish
				// The profile is deleted before the move is answered.
				browser.run({ _tag: "ShowProfileMenu", id: second.id, x: 40, y: 400 })
				yield* publish
				yield* play.click(HtmlLocator.role("menuitem", { name: "Delete Profile…" }))
				yield* publishUntil("the profile deleted", () => browser.state().profiles.length === 1)
				yield* TestClock.adjust("1 minute")
				yield* publish
				expect(asked.map((box) => box.message)).toEqual([
					`Move “staying.example” to ${second.name}?`,
					`Delete “${second.name}”?`,
				])
				expect(browser.state().activeProfileId).toBe(first)
				expect(browser.state().tabs.some((tab) => tab.id === id)).toBe(true)
			}),
		"Memory",
		{
			desktop: {
				drawsMenus: true,
				// The move waits to be answered; the delete is answered at once.
				ask: (_: unknown, box: MessageBox) =>
					Effect.sync(() => asked.push(box)).pipe(
						Effect.andThen(
							box.message.startsWith("Move") ? Effect.sleep("1 minute") : Effect.void,
						),
						Effect.as(0),
					),
			},
		},
	)
})

it("moves nothing out of the Private profile, even after another profile's tab", () => {
	const asked: Array<MessageBox> = []
	return withBrowserPlay(
		(_, browser) =>
			Effect.gen(function* () {
				const { first, second } = yield* twoProfiles(browser)
				browser.runUserAction("NewPrivateProfile", "Ui")
				yield* publishUntil("the Private profile", () =>
					browser.state().profiles.some((each) => each.private),
				)
				const hidden = browser.openTab("https://hidden.example/", true, "Today")
				browser.run({ _tag: "SelectProfile", id: second.id })
				const other = browser.openTab("https://other.example/", true, "Today")
				yield* publish
				browser.run({ _tag: "MoveTabsToProfile", ids: [other, hidden], profile: first })
				yield* publish
				expect(asked).toEqual([])
				expect(tabsOf(browser, first)).not.toContain("https://hidden.example/")
				expect(tabsOf(browser, first)).not.toContain("https://other.example/")
				expect(tabsOf(browser, second.id)).toContain("https://other.example/")
			}),
		"Memory",
		{ desktop: answering(0, asked) },
	)
})

it("lets go of a drag's profile once the tab drops on the page's edge or closes", () =>
	withBrowserPlay(
		(_, browser) =>
			Effect.gen(function* () {
				const { first } = yield* twoProfiles(browser)
				browser.runUserAction("NewProfile", "Ui")
				yield* publishUntil("the third profile", () => browser.state().profiles.length === 3)
				browser.run({ _tag: "CloseOverlay" })
				const third = browser.state().profiles[2]!
				browser.run({ _tag: "SelectProfile", id: first })
				const split = browser.openTab("https://split.example/", false, "Today")
				const closing = browser.openTab("https://closing.example/", false, "Today")
				browser.openTab("https://shown.example/", true, "Today")
				yield* publish
				// Two profiles away, the first's rows are kept only while one of its tabs is dragged.
				const keptFar = () => {
					browser.run({ _tag: "SelectProfile", id: third.id })
					const kept = browser.state().profiles.find((each) => each.id === first)?.tabs.length ?? 0
					browser.run({ _tag: "SelectProfile", id: first })
					return kept > 0
				}
				expect(keptFar()).toBe(false)
				browser.run({ _tag: "BeganTabDrag", id: split })
				expect(keptFar()).toBe(true)
				// Dropped on the page's edge: its `dragend` may never come.
				browser.run({ _tag: "SplitWithTab", id: split, side: "Right" })
				yield* publish
				expect(keptFar()).toBe(false)

				browser.run({ _tag: "BeganTabDrag", id: closing })
				browser.run({ _tag: "CloseTab", id: closing })
				yield* publish
				expect(keptFar()).toBe(false)
			}),
		"Memory",
	))

it("says in the question what stays behind and where Pinned tabs go", () => {
	const asked: Array<MessageBox> = []
	return withBrowserPlay(
		(_, browser) =>
			Effect.gen(function* () {
				const { second } = yield* twoProfiles(browser)
				const pinned = browser.openTab("https://pinned.example/", false, "Pinned")
				const beside = browser.openTab("https://beside.example/", false, "Today")
				const going = browser.openTab("https://going.example/", true, "Today")
				browser.run({ _tag: "SplitWithTab", id: beside, side: "Right" })
				yield* publish
				browser.run({ _tag: "MoveTabsToProfile", ids: [going], profile: second.id })
				browser.run({ _tag: "MoveTabsToProfile", ids: [going, pinned], profile: second.id })
				browser.run({ _tag: "MoveTabsToProfile", ids: [pinned], profile: second.id })
				yield* publish
				const tail = (box: MessageBox | undefined) => box?.detail?.replace(/^.*comes along\./, "")
				expect(asked.map(tail)).toEqual([
					" The tabs beside it in Split View stay here.",
					" The tabs beside them in Split View stay here. Pinned tabs and Favorites go into Today there.",
					" Pinned tabs and Favorites go into Today there.",
				])
			}),
		"Memory",
		{ desktop: answering(1, asked) },
	)
})
