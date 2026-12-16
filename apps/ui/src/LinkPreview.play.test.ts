import { type LinkKeys, NO_LINK_KEYS, type TabZone } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import type { Browser } from "../../shell/src/browser.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

type Views = Parameters<Parameters<typeof withBrowserPlay>[0]>[0]

/** What a page's link script says (`link-page.ts`) with no press before it: a page's own script can say it. */
const forge =
	(views: Views, page: number) =>
	(_tag: "Hover" | "Click", url: string, keys: Partial<LinkKeys> = {}) =>
		Effect.gen(function* () {
			views.memory.emit({
				_tag: "Message",
				id: page,
				channel: Channel.link,
				payload: { _tag, url, keys: { ...NO_LINK_KEYS, ...keys } },
			})
			yield* publish
		})

/** A person's press on the page, with the keys they hold, which only the host says (`Pressed`). */
const press =
	(views: Views, page: number) =>
	(keys: Partial<LinkKeys> = {}) =>
		Effect.sync(() => views.memory.emit({ _tag: "Pressed", id: page, ...NO_LINK_KEYS, ...keys }))

/**
 * What a page says through its link script (`link-page.ts`): a link under the pointer, or a click, which
 * a person's press on the page begins.
 */
const say =
	(views: Views, page: number) =>
	(_tag: "Hover" | "Click", url: string, keys: Partial<LinkKeys> = {}) =>
		Effect.gen(function* () {
			if (_tag === "Click") yield* press(views, page)(keys)
			yield* forge(views, page)(_tag, url, keys)
		})

const capsule = Locator.attr("class", "link-preview")
/** How far apart a page's modified clicks must be to be answered (`MODIFIED_CLICK_GAP_MS`). */
const CLICK_GAP = 1_000
/** How long after a press a page's click still counts (`PRESS_TO_CLICK_MS`). */
const PRESS_TO_CLICK = 2_000

/**
 * Opens a tab and waits for its page to go to its address, the Private profile's too, which agents cannot
 * see: a page says nothing of its links before its document.
 */
const loaded = (views: Views, browser: Browser["Service"], url: string, zone: TabZone = "Today") =>
	Effect.gen(function* () {
		const tab = browser.openTab(url, true, zone)
		const navigated = () =>
			views.memory.commands.findLast((cmd) => cmd.op === "navigate" && cmd.url === url)
		yield* publishUntil(url, () => navigated() !== undefined)
		yield* publish
		const page = navigated()!.id
		return { tab, page, link: say(views, page), forged: forge(views, page), press: press(views, page) }
	})

it("shows the link under the pointer at the page's bottom left, without its scheme", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link } = yield* loaded(views, browser, "https://example.com/")
			yield* publish
			yield* views.play.expect(capsule).toBeAbsent()

			yield* link("Hover", "https://adblock-tester.com/ad-blockers/")
			yield* views.play.expect(capsule).toHaveText("adblock-tester.com/ad-blockers")
			expect(browser.state().linkPreview).toMatchObject({
				url: "https://adblock-tester.com/ad-blockers/",
				click: null,
			})

			// The pointer left the link: the capsule goes.
			yield* link("Hover", "")
			yield* views.play.expect(capsule).toBeAbsent()
			expect(browser.state().linkPreview).toBeNull()
		}),
	))

it("says what a click will do while ⇧, ⌥ or ⌘ is held, the address whole", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link } = yield* loaded(views, browser, "https://example.com/")
			const url = "https://fast.com/"
			yield* link("Hover", url, { shift: true })
			yield* views.play.expect(capsule).toHaveText("Open https://fast.com in Peek")
			yield* link("Hover", url, { alt: true })
			yield* views.play.expect(capsule).toHaveText("Open https://fast.com in Split View")
			yield* link("Hover", url, { meta: true })
			yield* views.play.expect(capsule).toHaveText("Open https://fast.com in a new tab")
			yield* link("Hover", url, { meta: true, shift: true })
			yield* views.play.expect(capsule).toHaveText("Open https://fast.com in a new tab and focus it")
			yield* link("Hover", url, { meta: true, alt: true })
			yield* views.play.expect(capsule).toHaveText("Open https://fast.com in a Little Arc")
			// Let go, it is the address again.
			yield* link("Hover", url)
			yield* views.play.expect(capsule).toHaveText("fast.com")
		}),
	))

it("draws the capsule as a dark shade of the space's colour", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link } = yield* loaded(views, browser, "https://example.com/")
			yield* link("Hover", "https://example.org/")
			yield* views.play.expect(capsule).toHaveAttribute("data-fill", /^#[0-9a-f]{6}$/)
		}),
	))

it("leaves the link preview of a tab that is no longer on screen", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link } = yield* loaded(views, browser, "https://a.example/")
			yield* link("Hover", "https://a.example/next")
			yield* views.play.expect(capsule).toHaveText("a.example/next")
			browser.openTab("https://b.example/", true, "Today")
			yield* publish
			yield* views.play.expect(capsule).toBeAbsent()
			// The page the pointer is not over says nothing that shows.
			yield* link("Hover", "https://a.example/again")
			expect(browser.state().linkPreview).toBeNull()
		}),
	))

it("opens a ⇧-clicked link in Peek over the tab it came from", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { tab, link } = yield* loaded(views, browser, "https://example.com/")
			const count = browser.state().tabs.length
			yield* link("Click", "https://elsewhere.example/story", { shift: true })
			expect(browser.state().overlay?._tag).toBe("Peek")
			expect(browser.state().tabs).toHaveLength(count)
			expect(browser.activeTabId()).toBe(tab)
		}),
	))

it("opens a ⌥-clicked link beside its tab in Split View", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { tab, link } = yield* loaded(views, browser, "https://example.com/")
			yield* link("Click", "https://beside.example/", { alt: true })
			const beside = browser.state().tabs.find((each) => each.url === "https://beside.example/")
			expect(beside).toBeDefined()
			expect(browser.state().splits.find((split) => split.tabs.includes(tab))?.tabs).toEqual([
				tab,
				beside?.id,
			])
		}),
	))

it("opens a ⌥⌘-clicked link in a Little Arc", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link } = yield* loaded(views, browser, "https://example.com/")
			const count = browser.state().tabs.length
			yield* link("Click", "https://small.example/", { alt: true, meta: true })
			expect(browser.state().littleArcs.map((little) => little.url)).toEqual(["https://small.example/"])
			expect(browser.state().tabs).toHaveLength(count)
		}),
	))

it("opens a ⇧-clicked link in a tab in the Private profile, which has no Peek, and says so", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			browser.runUserAction("NewPrivateProfile", "Ui")
			yield* publishUntil("the Private profile", () =>
				browser.state().profiles.some((each) => each.private),
			)
			const { link } = yield* loaded(views, browser, "https://example.com/")
			// A new Private profile opens the command bar, which the preview stays under.
			browser.run({ _tag: "CloseOverlay" })
			yield* link("Hover", "https://secret.example/", { shift: true })
			// It shows once the command bar has gone.
			yield* publishUntil("the preview", () => browser.state().linkPreview !== null)
			yield* views.play
				.expect(capsule)
				.toHaveText("Open https://secret.example in a new tab and focus it")
			yield* link("Hover", "https://secret.example/", { meta: true, alt: true })
			yield* views.play.expect(capsule).toHaveText("Open https://secret.example in Split View")
			yield* link("Click", "https://secret.example/", { shift: true })
			// A tab, which agents do not see in Private: the engine was asked for the page, in no window of its own.
			const opened = views.memory.commands.filter(
				(cmd) => cmd.op === "navigate" && cmd.url === "https://secret.example/",
			)
			expect(opened).toHaveLength(1)
			expect(views.memory.commands.some((cmd) => cmd.op === "window" && cmd.role === "little")).toBe(
				false,
			)
			yield* views.play.expect(Locator.attr("class", "peek-card")).toBeAbsent()
		}),
	))

it("ignores what a page says that is not a link report, or a link to no web page", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { page } = yield* loaded(views, browser, "https://example.com/")
			views.memory.emit({ _tag: "Message", id: page, channel: Channel.link, payload: { url: 1 } })
			views.memory.emit({
				_tag: "Message",
				id: page,
				channel: Channel.link,
				payload: {
					_tag: "Click",
					url: "javascript:alert(1)",
					keys: { ...NO_LINK_KEYS, shift: true },
				},
			})
			yield* publish
			expect(browser.state().linkPreview).toBeNull()
			expect(browser.state().overlay).toBeNull()
		}),
	))

it("says and opens a tab in front for ⌥ over a Favorite, and Peek for ⇧⌘ to another site", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { tab, link } = yield* loaded(views, browser, "https://news.example/", "Favorite")
			yield* link("Hover", "https://fast.example/", { alt: true })
			yield* views.play
				.expect(capsule)
				.toHaveText("Open https://fast.example in a new tab and focus it")
			// A Favorite's links to other sites float in Peek, the engine's ⇧⌘-click's too.
			yield* link("Hover", "https://fast.example/", { meta: true, shift: true })
			yield* views.play.expect(capsule).toHaveText("Open https://fast.example in Peek")
			yield* link("Click", "https://fast.example/", { alt: true })
			const opened = browser.state().tabs.find((each) => each.url === "https://fast.example/")
			expect(opened?.zone).toBe("Today")
			expect(browser.activeTabId()).toBe(opened?.id)
			expect(browser.state().splits.some((split) => split.tabs.includes(tab))).toBe(false)
		}),
	))

it("says a tab in front for ⌥ when the split has all its tabs", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link } = yield* loaded(views, browser, "https://example.com/")
			for (const each of ["https://b.example/", "https://c.example/", "https://d.example/"]) {
				yield* link("Click", each, { alt: true })
				// A page has one modified click answered a second.
				yield* TestClock.adjust(CLICK_GAP)
				yield* publish
			}
			yield* link("Hover", "https://e.example/", { alt: true })
			yield* views.play.expect(capsule).toHaveText("Open https://e.example in a new tab and focus it")
		}),
	))

it("takes no click from a tab off screen, which the pointer cannot be over", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link } = yield* loaded(views, browser, "https://a.example/")
			yield* loaded(views, browser, "https://b.example/")
			const count = browser.state().tabs.length
			yield* link("Click", "https://c.example/", { shift: true })
			yield* link("Click", "https://c.example/", { alt: true })
			expect(browser.state().overlay).toBeNull()
			expect(browser.state().tabs).toHaveLength(count)
			expect(browser.state().splits).toEqual([])
		}),
	))

it("opens a ⇧-clicked link in Peek's page in a tab, as Peek's links that open tabs do", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link } = yield* loaded(views, browser, "https://example.com/")
			yield* link("Click", "https://story.example/", { shift: true })
			const peeked = () =>
				views.memory.commands.findLast(
					(cmd) => cmd.op === "navigate" && cmd.url === "https://story.example/",
				)
			yield* publishUntil("Peek's page", () => peeked() !== undefined)
			yield* say(views, peeked()!.id)("Click", "https://further.example/", { shift: true })
			const opened = browser.state().tabs.find((each) => each.url === "https://further.example/")
			expect(opened).toBeDefined()
			expect(browser.activeTabId()).toBe(opened?.id)
		}),
	))

it("opens nothing but a web page for a click Peek's page says it made", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link } = yield* loaded(views, browser, "https://example.com/")
			yield* link("Click", "https://story.example/", { shift: true })
			const peeked = () =>
				views.memory.commands.findLast(
					(cmd) => cmd.op === "navigate" && cmd.url === "https://story.example/",
				)
			yield* publishUntil("Peek's page", () => peeked() !== undefined)
			const tabs = browser.state().tabs.length
			// A page can call its link script's handler itself.
			const peek = say(views, peeked()!.id)
			yield* peek("Click", "file:///etc/passwd", { shift: true })
			yield* peek("Click", "chrome://settings", { shift: true })
			yield* peek("Click", "https://fine.example/", { shift: true, ctrl: true })
			// Without a person's press on Peek's page, not even a web page.
			yield* TestClock.adjust(CLICK_GAP)
			yield* forge(views, peeked()!.id)("Click", "https://unpressed.example/", { shift: true })
			expect(browser.state().tabs).toHaveLength(tabs)
		}),
	))

it("opens nothing for a click Bark does not answer, a plain one or a ⌃ one, which a page can say itself", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { tab, link } = yield* loaded(views, browser, "https://example.com/")
			const tabs = browser.state().tabs.length
			yield* link("Click", "https://plain.example/")
			yield* link("Click", "https://ctrl.example/", { ctrl: true, shift: true })
			yield* link("Click", "https://meta.example/", { meta: true })
			expect(browser.state().tabs).toHaveLength(tabs)
			expect(browser.activeTabId()).toBe(tab)
			expect(browser.state().overlay).toBeNull()
		}),
	))

it("answers one modified click a second from a page, and opens the rest as the engine would have", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link } = yield* loaded(views, browser, "https://example.com/")
			for (const n of [1, 2, 3, 4, 5, 6])
				yield* link("Click", `https://burst${n}.example/`, { alt: true, meta: true })
			expect(browser.state().littleArcs).toHaveLength(1)
			// The link script took each from the engine, so none is lost: ⌥⌘, as ⌘, opens a tab behind.
			expect(browser.state().tabs.map((tab) => tab.url)).toEqual(
				expect.arrayContaining([2, 3, 4, 5, 6].map((n) => `https://burst${n}.example/`)),
			)
			expect(browser.state().tabs.find((tab) => tab.id === browser.state().activeTabId)?.url).toBe(
				"https://example.com/",
			)
			yield* TestClock.adjust(CLICK_GAP)
			yield* link("Click", "https://later.example/", { alt: true, meta: true })
			expect(browser.state().littleArcs).toHaveLength(2)
		}),
	))

it("opens nothing for a click a page says without a person's press, however it is held", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { forged } = yield* loaded(views, browser, "https://example.com/")
			yield* forged("Click", "https://little.example/", { alt: true, meta: true })
			yield* forged("Click", "https://peek.example/", { shift: true })
			yield* forged("Click", "https://split.example/", { alt: true })
			expect(browser.state().littleArcs).toEqual([])
			expect(browser.state().overlay).toBeNull()
			expect(browser.state().splits).toEqual([])
		}),
	))

it("answers one click for a person's press, however many a page says after it", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { forged, press } = yield* loaded(views, browser, "https://example.com/")
			yield* press({ alt: true, meta: true })
			for (const n of [1, 2, 3, 4, 5, 6])
				yield* forged("Click", `https://burst${n}.example/`, { alt: true, meta: true })
			expect(browser.state().littleArcs).toHaveLength(1)
			// Past the gap between clicks, the press is still used up.
			yield* TestClock.adjust(CLICK_GAP)
			yield* forged("Click", "https://later.example/", { alt: true, meta: true })
			expect(browser.state().littleArcs).toHaveLength(1)
		}),
	))

it("answers one click for each press, however soon the next comes", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link, forged } = yield* loaded(views, browser, "https://example.com/")
			yield* link("Click", "https://first.example/", { alt: true, meta: true })
			expect(browser.state().littleArcs).toHaveLength(1)
			// Past the gap between clicks, and well within the press's time: the press is used up.
			yield* TestClock.adjust(CLICK_GAP)
			yield* forged("Click", "https://second.example/", { alt: true, meta: true })
			expect(browser.state().littleArcs).toHaveLength(1)
		}),
	))

it("answers a click only soon after its press, as a person's click is", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { forged, press } = yield* loaded(views, browser, "https://example.com/")
			yield* press({ alt: true, meta: true })
			yield* TestClock.adjust(PRESS_TO_CLICK + 1)
			yield* forged("Click", "https://stale.example/", { alt: true, meta: true })
			expect(browser.state().littleArcs).toEqual([])
			// A person's slow click on a busy page: the engine's ⌥⌘ (a tab behind), not nothing.
			expect(browser.state().tabs.map((tab) => tab.url)).toContain("https://stale.example/")
			yield* press({ alt: true, meta: true })
			yield* forged("Click", "https://fresh.example/", { alt: true, meta: true })
			expect(browser.state().littleArcs).toHaveLength(1)
		}),
	))

it("downloads a ⌥-click it does not answer, and opens a ⇧-click's in a tab in front, as the engine would", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link } = yield* loaded(views, browser, "https://example.com/")
			yield* link("Click", "https://split.example/", { alt: true })
			yield* link("Click", "https://file.example/report.pdf", { alt: true })
			expect(
				views.memory.commands.filter((cmd) => cmd.op === "download").map((cmd) => cmd.url),
			).toEqual(["https://file.example/report.pdf"])
			yield* TestClock.adjust(CLICK_GAP)
			yield* link("Click", "https://peek.example/", { shift: true })
			yield* link("Click", "https://window.example/", { shift: true })
			yield* publish
			const shown = browser.state().tabs.find((tab) => tab.id === browser.state().activeTabId)
			expect(shown?.url).toBe("https://window.example/")
		}),
	))

it("answers a click only held as its press was, so a page cannot make a plain click a modified one", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { forged, press } = yield* loaded(views, browser, "https://example.com/")
			yield* press()
			yield* forged("Click", "https://little.example/", { alt: true, meta: true })
			yield* press({ shift: true })
			yield* forged("Click", "https://split.example/", { alt: true })
			expect(browser.state().littleArcs).toEqual([])
			expect(browser.state().splits).toEqual([])
			yield* press({ alt: true })
			yield* forged("Click", "https://split.example/", { alt: true })
			expect(browser.state().splits).toHaveLength(1)
		}),
	))

it("opens nothing from a click under an overlay, which the pointer cannot reach", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link } = yield* loaded(views, browser, "https://example.com/")
			browser.runUserAction("OpenLocation", "Ui")
			yield* publishUntil("the command bar", () => browser.state().overlay !== null)
			const overlay = browser.state().overlay?._tag
			yield* link("Click", "https://under.example/", { shift: true })
			expect(browser.state().overlay?._tag).toBe(overlay)
			expect(browser.state().splits).toEqual([])
		}),
	))

it("shows a hovered address only as the URL parser writes it", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const { link } = yield* loaded(views, browser, "https://example.com/")
			yield* link("Hover", "Your account is locked, call 555-0100")
			expect(browser.state().linkPreview).toBeNull()
			yield* link("Hover", `https://example.com/${"a".repeat(3000)}`)
			expect(browser.state().linkPreview).toBeNull()
			// An international host in punycode, a right-to-left mark escaped.
			yield* link("Hover", "https://bücher.example/\u202Etxt.exe")
			expect(browser.state().linkPreview?.url).toBe("https://xn--bcher-kva.example/%E2%80%AEtxt.exe")
		}),
	))
