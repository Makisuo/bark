import { ShellCommand, type TabId } from "@bark/protocol"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Effect } from "effect"
import { expect, it } from "vitest"
import type { Browser } from "../../shell/src/browser.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

type Views = Parameters<Parameters<typeof withBrowserPlay>[0]>[0]

const openInTab = HtmlLocator.role("button", { name: "Open in Tab" })

/** A click as a mouse makes it, with ⌘ held or not. */
const clickWith = (meta: boolean) => ({
	button: 0,
	x: 0,
	y: 0,
	shift: false,
	ctrl: false,
	alt: false,
	meta,
	pointerType: "mouse",
})

const pageOf = (browser: Browser["Service"], id: TabId) => browser.contentsOf(id)!.id

/** The tab's page asks for `url` in a tab in front: a target=_blank link, or `window.open` without features. */
const opensTab = (views: Views, browser: Browser["Service"], id: TabId, url: string) =>
	Effect.gen(function* () {
		views.memory.emit({ _tag: "Open", id: pageOf(browser, id), url, disposition: "ForegroundTab" })
		yield* publish
	})

const peeking = (browser: Browser["Service"]) =>
	browser.state().overlay?._tag === "Peek" ? (browser.state().peek?.url ?? null) : null

const tabUrls = (browser: Browser["Service"]) => browser.state().tabs.map((tab) => tab.url)

const shown = (browser: Browser["Service"]) => {
	const state = browser.state()
	return state.tabs.find((tab) => tab.id === state.activeTabId)
}

it("peeks a Pinned tab's link that asks for a tab, on its own site too, as Arc does; a page a script fills stays a tab", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const pinned = browser.openTab("https://mail.example/inbox", true, "Pinned")
			yield* publish
			yield* opensTab(views, browser, pinned, "https://mail.example/message/42")
			yield* publishUntil("Peek", () => peeking(browser) !== null)
			expect(peeking(browser)).toBe("https://mail.example/message/42")
			browser.run(ShellCommand.cases.CloseOverlay.make({}))
			yield* publish
			// A blank page a script writes into needs its opener: a tab, not Peek.
			yield* opensTab(views, browser, pinned, "about:blank")
			expect(peeking(browser)).toBeNull()
			// A Today tab's link opens a tab, as ever.
			const today = browser.openTab("https://news.example/", true, "Today")
			yield* publish
			yield* opensTab(views, browser, today, "https://elsewhere.example/story")
			expect(peeking(browser)).toBeNull()
			expect(tabUrls(browser)).toContain("https://elsewhere.example/story")
		}),
	))

it("loads the page in the tab Peek came from on a ⌘-click of Open in Tab, and keeps it as a Today tab on a click", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const pinned = browser.openTab("https://mail.example/inbox", true, "Pinned")
			yield* publish
			const before = pageOf(browser, pinned)
			yield* opensTab(views, browser, pinned, "https://docs.example/plan")
			yield* publishUntil("Peek", () => peeking(browser) !== null)
			yield* views.play.fire(openInTab, "click", clickWith(true))
			yield* publishUntil("Peek closed", () => peeking(browser) === null)
			expect(browser.state().activeTabId).toBe(pinned)
			// Its own page loads it, history and all: not a new page in its place.
			expect(pageOf(browser, pinned)).toBe(before)
			expect(browser.contentsOf(pinned)?.isDestroyed()).toBe(false)
			expect(
				views.memory.commands.some(
					(cmd) =>
						cmd.op === "navigate" &&
						cmd.id === pageOf(browser, pinned) &&
						cmd.url === "https://docs.example/plan",
				),
			).toBe(true)
			expect(tabUrls(browser).filter((url) => url === "https://docs.example/plan")).toHaveLength(1)

			yield* opensTab(views, browser, pinned, "https://docs.example/other")
			yield* publishUntil("Peek", () => peeking(browser) !== null)
			yield* views.play.fire(openInTab, "click", clickWith(false))
			yield* publishUntil("Peek closed", () => peeking(browser) === null)
			expect(shown(browser)).toMatchObject({ url: "https://docs.example/other", zone: "Today" })
		}),
	))

it("closes a tab a link opened on Back, once its page has nothing behind it, and shows the tab the link came from", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const source = browser.openTab("https://news.example/", true, "Today")
			yield* publish
			yield* opensTab(views, browser, source, "https://story.example/1")
			yield* publishUntil("the story's tab", () => shown(browser)?.url === "https://story.example/1")
			const story = browser.state().activeTabId!
			// Back is there though the page has no history: it leads to the referrer.
			expect(shown(browser)?.canGoBack).toBe(true)
			// The page's own history first.
			yield* browser.contentsOf(story)!.loadAndWait("https://story.example/2")
			browser.runUserAction("GoBack", "Ui")
			yield* publishUntil("the first page", () => shown(browser)?.url === "https://story.example/1")
			expect(browser.state().activeTabId).toBe(story)
			browser.runUserAction("GoBack", "Ui")
			yield* publishUntil("the referrer", () => browser.state().activeTabId === source)
			yield* publishUntil(
				"the story's tab closed",
				() => !tabUrls(browser).includes("https://story.example/1"),
			)
		}),
	))

it("has no Back to a referrer moved to another profile, nor on a Pinned tab", () =>
	withBrowserPlay(
		(views, browser) =>
			Effect.gen(function* () {
				const first = browser.state().activeProfileId
				browser.runUserAction("NewProfile", "Ui")
				yield* publishUntil("the second profile", () => browser.state().profiles.length === 2)
				browser.run(ShellCommand.cases.CloseOverlay.make({}))
				const second = browser.state().profiles.find((each) => each.id !== first)!.id
				browser.run(ShellCommand.cases.SelectProfile.make({ id: first }))
				yield* publish

				const source = browser.openTab("https://news.example/", true, "Today")
				yield* publish
				yield* opensTab(views, browser, source, "https://story.example/1")
				yield* publishUntil(
					"the story's tab",
					() => shown(browser)?.url === "https://story.example/1",
				)
				const story = browser.state().activeTabId!
				// The tab it came from moves to another profile: Back leads nowhere, and shows nothing of it.
				browser.run(ShellCommand.cases.MoveTabsToProfile.make({ ids: [source], profile: second }))
				yield* publishUntil(
					"the referrer moved",
					() =>
						browser.state().activeProfileId === second &&
						tabUrls(browser).includes("https://news.example/"),
				)
				browser.run(ShellCommand.cases.SelectProfile.make({ id: first }))
				browser.run(ShellCommand.cases.SelectTab.make({ id: story }))
				yield* publish
				expect(browser.state().activeTabId).toBe(story)
				expect(shown(browser)?.canGoBack).toBe(false)
				browser.runUserAction("GoBack", "Ui")
				yield* publish
				expect(browser.state().activeProfileId).toBe(first)
				expect(browser.state().activeTabId).toBe(story)

				// A link's tab pinned is kept: Back doesn't close it.
				const home = browser.openTab("https://home.example/", true, "Today")
				yield* publish
				yield* opensTab(views, browser, home, "https://app.example/")
				yield* publishUntil("the app's tab", () => shown(browser)?.url === "https://app.example/")
				const app = browser.state().activeTabId!
				browser.run(ShellCommand.cases.MoveTab.make({ id: app, zone: "Pinned", index: 0 }))
				yield* publish
				expect(shown(browser)?.zone).toBe("Pinned")
				expect(shown(browser)?.canGoBack).toBe(false)
				browser.runUserAction("GoBack", "Ui")
				yield* publish
				expect(browser.state().activeTabId).toBe(app)
			}),
		"Memory",
		{ desktop: { ask: () => Effect.succeed(0) } },
	))

it("shows the referrer at once, waking no tab in between, and lets a page with a draft ask to stay", () => {
	let leave = false
	const questions: Array<string> = []
	return withBrowserPlay(
		(views, browser) =>
			Effect.gen(function* () {
				const source = browser.openTab("https://news.example/", true, "Today")
				const behind = browser.openTab("https://behind.example/", false, "Today")
				yield* publish
				yield* opensTab(views, browser, source, "https://story.example/draft")
				yield* publishUntil(
					"the story's tab",
					() => shown(browser)?.url === "https://story.example/draft",
				)
				const story = browser.state().activeTabId!
				const asleepBefore = browser.state().tabs.find((tab) => tab.id === behind)?.asleep
				const selected: Array<TabId | null> = []
				// The page has a draft: it asks before it goes.
				views.memory.asking.add(Number(pageOf(browser, story)))
				browser.runUserAction("GoBack", "Ui")
				selected.push(browser.state().activeTabId)
				yield* publishUntil("Leave site?", () => questions.includes("Leave this site?"))
				yield* publish
				// Stay: the tab is kept, and shown again for the question.
				expect(selected).toEqual([source])
				expect(browser.state().activeTabId).toBe(story)
				expect(tabUrls(browser)).toContain("https://story.example/draft")
				leave = true
				browser.runUserAction("GoBack", "Ui")
				selected.push(browser.state().activeTabId)
				yield* publishUntil(
					"the story's tab closed",
					() => !tabUrls(browser).includes("https://story.example/draft"),
				)
				expect(selected).toEqual([source, source])
				expect(browser.state().activeTabId).toBe(source)
				expect(browser.state().tabs.find((tab) => tab.id === behind)?.asleep).toBe(asleepBefore)
			}),
		"Memory",
		{
			desktop: {
				ask: (_: unknown, box: { readonly message: string }) =>
					Effect.sync(() => {
						questions.push(box.message)
						return leave ? 0 : 1
					}),
			},
		},
	)
})
