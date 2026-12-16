import { type BrowserState, type EnginePromptAnswer, EnginePromptId, type TabId } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { sidebar } from "./rune/fixture.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"
import { mountOverlay, runPlay } from "./test-play.ts"

const anchor = { x: 120, y: 20, width: 28, height: 28 }
const engineRow = HtmlLocator.role("button", { name: /^WebKit/ })
const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const prompt = HtmlLocator.role("alertdialog", { name: "Open in WebKit" })

type Browser = Parameters<Parameters<typeof withBrowserPlay>[0]>[1]
type Memory = Parameters<Parameters<typeof withBrowserPlay>[0]>[0]["chromium"]

/** What a page says on the binding: a failure's reason and the origin of the frame that saw it. */
interface Word {
	readonly reason: string
	readonly origin: string
}

/** What a page in the tab says on the media player's binding, as any of its frames, or a forger, could. */
const say = (browser: Browser, chromium: Memory, tab: TabId, payload: Word) => {
	const page = browser.contentsOf(tab)
	if (page === undefined) throw new Error("The tab has no page")
	chromium.emit({ _tag: "Message", id: page.id, channel: Channel.widevine, payload })
}
const refused = (origin: string) => ({ reason: "Refused", origin })

const engineOf = (state: BrowserState) => state.engineTrial?.current
const asked = (browser: Browser) => browser.state().overlay?._tag === "EnginePrompt"

/** Answers the question on screen as the prompt's buttons do. */
const answer = (browser: Browser, reply: EnginePromptAnswer) => {
	const question = browser.state().enginePrompt
	if (question === undefined) throw new Error("Nothing is asked")
	browser.run({ _tag: "AnswerEnginePrompt", id: question.id, answer: reply })
}

/** A film's report of its media, `position` seconds in. */
const film = (position: number) => ({
	title: "Film",
	artist: "",
	album: "",
	artwork: null,
	playing: false,
	canPlay: true,
	canPause: true,
	canPrevious: false,
	canNext: false,
	position,
	duration: 6000,
	rate: 1,
	video: true,
})

const opened = (browser: Browser, url: string, select = true) =>
	Effect.gen(function* () {
		const tab = browser.openTab(url, select, "Today")
		yield* publishUntil(`${url}'s page`, () => browser.contentsOf(tab) !== undefined)
		return tab
	})

it("asks before opening a page whose Widevine failed in WebKit, and moves nothing on a forged word", () =>
	withBrowserPlay(
		({ play, chromium }, browser) =>
			Effect.gen(function* () {
				const tab = yield* opened(browser, "https://films.example/watch/1")
				expect(engineOf(browser.state())).toBe("Chromium")

				// What a page's own scripts send on the binding that is no failure asks nothing.
				say(browser, chromium, tab, { reason: "Nope", origin: "https://films.example" })
				yield* publish
				expect(browser.state().overlay).toBeNull()

				// A page with no protected media at all can say its Widevine failed: it is only asked about.
				say(browser, chromium, tab, refused("https://films.example"))
				yield* publishUntil("the question", () => asked(browser))
				expect(engineOf(browser.state())).toBe("Chromium")
				expect(browser.state().enginePrompt).toMatchObject({ site: "films.example", always: true })
				yield* play.expect(prompt).toHaveText(/films\.example couldn't play in Chromium/)
				// A click the page lures to where the card appears answers nothing at first.
				yield* play.expect(button("Always for films.example")).toHaveAttribute("disabled")
				yield* TestClock.adjust(500)
				yield* play.click(button("Always for films.example"))
				yield* publishUntil("the page in WebKit", () => engineOf(browser.state()) === "WebKit")
				expect(browser.state().engineTrial?.siteEngine).toBe("WebKit")
				expect(browser.state().tabs.find((each) => each.id === tab)?.url).toBe(
					"https://films.example/watch/1",
				)
				yield* TestClock.adjust(1000)
				yield* publish
				expect(browser.state().overlay).toBeNull()

				// Site Controls takes it back, and then the site keeps to Chromium without asking.
				browser.run({ _tag: "OpenSiteControls", anchor })
				yield* publish
				yield* play.expect(engineRow).toHaveAttribute("aria-pressed", "true")
				yield* play.click(engineRow)
				yield* publishUntil(
					"the page back in Chromium",
					() => engineOf(browser.state()) === "Chromium",
				)
				yield* play.keydown("document", "Escape")
				yield* TestClock.adjust(1000)
				yield* publish
				say(browser, chromium, tab, refused("https://films.example"))
				yield* publish
				yield* publish
				expect(browser.state().overlay).toBeNull()
			}),
		"Hybrid",
	))

it("opens the page once, or not now, and asks no more about the site until Bark restarts", () =>
	withBrowserPlay(
		({ chromium }, browser) =>
			Effect.gen(function* () {
				const first = yield* opened(browser, "https://music.example/track/1")
				say(browser, chromium, first, refused("https://music.example"))
				yield* publishUntil("the question", () => asked(browser))
				answer(browser, "Once")
				yield* publishUntil("the page in WebKit", () => engineOf(browser.state()) === "WebKit")
				// Once keeps nothing: the site still opens in Chromium.
				expect(browser.state().engineTrial?.siteEngine).toBe("Chromium")
				const second = yield* opened(browser, "https://music.example/track/2")
				expect(engineOf(browser.state())).toBe("Chromium")
				say(browser, chromium, second, refused("https://music.example"))
				yield* publishUntil("the question again", () => asked(browser))
				answer(browser, "NotNow")
				yield* publishUntil("no question", () => !asked(browser))
				expect(engineOf(browser.state())).toBe("Chromium")
				const third = yield* opened(browser, "https://music.example/track/3")
				say(browser, chromium, third, refused("https://music.example"))
				yield* publish
				yield* publish
				expect(browser.state().overlay).toBeNull()
			}),
		"Hybrid",
	))

it("offers a mixed site's page this time only, and goes on from where its media was", () =>
	withBrowserPlay(
		({ chromium, memory }, browser) =>
			Effect.gen(function* () {
				const tab = yield* opened(browser, "https://www.youtube.com/watch?v=film")
				const page = browser.contentsOf(tab)
				if (page === undefined) throw new Error("YouTube's tab has no page")
				const report = {
					title: "Film",
					artist: "",
					album: "",
					artwork: null,
					playing: false,
					canPlay: true,
					canPause: true,
					canPrevious: false,
					canNext: false,
					position: 42,
					duration: 6000,
					rate: 1,
					video: true,
				}
				chromium.emit({ _tag: "Message", id: page.id, channel: Channel.media, payload: report })
				say(browser, chromium, tab, { reason: "KeysFailed", origin: "https://www.youtube.com" })
				yield* publishUntil("the question", () => asked(browser))
				expect(browser.state().enginePrompt).toMatchObject({ site: "youtube.com", always: false })
				answer(browser, "Once")
				yield* publishUntil("the page in WebKit", () => engineOf(browser.state()) === "WebKit")
				expect(browser.state().engineTrial?.siteEngine).toBe("Chromium")
				const inWebKit = browser.contentsOf(tab)
				if (inWebKit === undefined) throw new Error("The tab has no page in WebKit")
				memory.emit({
					_tag: "Message",
					id: inWebKit.id,
					channel: Channel.media,
					payload: { ...report, position: 0 },
				})
				yield* publish
				expect(
					memory.commands.some(
						(command) =>
							command.op === "mediaSeek" && command.id === inWebKit.id && command.value === 42,
					),
				).toBe(true)
			}),
		"Hybrid",
	))

it("keeps Always to the profile it was answered in, and the Private profile keeps nothing", () =>
	withBrowserPlay(
		({ chromium }, browser) =>
			Effect.gen(function* () {
				const first = yield* opened(browser, "https://films.example/watch/1")
				say(browser, chromium, first, refused("https://films.example"))
				yield* publishUntil("the question", () => asked(browser))
				answer(browser, "Always")
				yield* publishUntil("the page in WebKit", () => engineOf(browser.state()) === "WebKit")
				const personal = browser.state().activeProfileId

				browser.runUserAction("NewProfile", "Ui")
				yield* publishUntil("another profile", () => browser.state().activeProfileId !== personal)
				// The new profile's name and icon editor is over the page.
				browser.run({ _tag: "CloseOverlay" })
				yield* publish
				const work = yield* opened(browser, "https://films.example/watch/work")
				expect(browser.state().engineTrial).toMatchObject({
					current: "Chromium",
					siteEngine: "Chromium",
				})
				say(browser, chromium, work, refused("https://films.example"))
				yield* publishUntil("the other profile's question", () => asked(browser))
				expect(browser.state().enginePrompt?.always).toBe(true)
				answer(browser, "NotNow")
				yield* publish

				browser.runUserAction("NewPrivateProfile", "Ui")
				yield* publishUntil("the Private profile", () =>
					browser.state().profiles.some((p) => p.private),
				)
				// It opens on its new tab palette.
				browser.run({ _tag: "CloseOverlay" })
				yield* publish
				// A Private tab's page is kept from the test API: it is the last page Chromium was asked to make.
				const pages = chromium.commands.length
				browser.openTab("https://films.example/watch/secret", true, "Today")
				yield* publishUntil("the private page", () =>
					chromium.commands.slice(pages).some((command) => command.op === "create"),
				)
				const secret = chromium.commands.slice(pages).findLast((command) => command.op === "create")
				if (secret?.op !== "create") throw new Error("The private tab has no page")
				expect(engineOf(browser.state())).toBe("Chromium")
				chromium.emit({
					_tag: "Message",
					id: secret.id,
					channel: Channel.widevine,
					payload: refused("https://films.example"),
				})
				yield* publishUntil("the Private profile's question", () => asked(browser))
				expect(browser.state().enginePrompt?.always).toBe(false)
				answer(browser, "Always")
				yield* publishUntil(
					"the private page in WebKit",
					() => engineOf(browser.state()) === "WebKit",
				)
				// Opened this time only: the Private profile kept no choice.
				browser.openTab("https://films.example/watch/2", true, "Today")
				yield* publishUntil(
					"the next private page in Chromium",
					() => engineOf(browser.state()) === "Chromium",
				)

				browser.run({ _tag: "SelectProfile", id: personal })
				yield* publish
				yield* opened(browser, "https://films.example/watch/3")
				expect(engineOf(browser.state())).toBe("WebKit")
			}),
		"Hybrid",
	))

it("asks a tab in the background once it is shown, and waits for an overlay over it to close", () =>
	withBrowserPlay(
		({ chromium }, browser) =>
			Effect.gen(function* () {
				const front = yield* opened(browser, "https://news.example/")
				const behind = yield* opened(browser, "https://films.example/watch/1", false)
				say(browser, chromium, behind, refused("https://films.example"))
				yield* publish
				yield* publish
				expect(browser.state().overlay).toBeNull()
				expect(browser.state().enginePrompt).toBeUndefined()
				browser.run({ _tag: "SelectTab", id: behind })
				yield* publishUntil("the question on the tab shown", () => asked(browser))
				browser.run({ _tag: "SelectTab", id: front })
				yield* publishUntil("no question over another tab", () => !asked(browser))

				// A word while the find bar is over the tab waits for it to close.
				const shown = yield* opened(browser, "https://films.example/watch/2")
				browser.runUserAction("FindInPage", "Ui")
				yield* publishUntil("the find bar", () => browser.state().overlay?._tag === "Find")
				say(browser, chromium, shown, refused("https://films.example"))
				yield* publish
				yield* publish
				expect(browser.state().overlay?._tag).toBe("Find")
				browser.run({ _tag: "CloseOverlay" })
				yield* publishUntil("the question after the find bar", () => asked(browser))
				expect(engineOf(browser.state())).toBe("Chromium")
			}),
		"Hybrid",
	))

it("asks nothing of a word from another site, or of a tab the person opened in Chromium", () =>
	withBrowserPlay(
		({ chromium }, browser) =>
			Effect.gen(function* () {
				const tab = yield* opened(browser, "https://films.example/watch/1")
				// A frame of another site, or a word that comes after the tab left the site.
				say(browser, chromium, tab, refused("https://ads.example"))
				browser.run({ _tag: "NavigateTab", id: tab, input: "https://news.example/" })
				yield* publishUntil(
					"the tab on another site",
					() =>
						browser.state().tabs.find((each) => each.id === tab)?.url === "https://news.example/",
				)
				say(browser, chromium, tab, refused("https://films.example"))
				yield* publish
				yield* publish
				expect(browser.state().overlay).toBeNull()

				// Netflix opens in WebKit; the person puts this tab in Chromium on purpose.
				const netflix = browser.openTab("https://www.netflix.com/watch/1", true, "Today")
				yield* publishUntil("Netflix in WebKit", () => engineOf(browser.state()) === "WebKit")
				browser.runUserAction("OpenInOtherEngine", "Ui")
				yield* publishUntil("Netflix in Chromium", () => engineOf(browser.state()) === "Chromium")
				say(browser, chromium, netflix, refused("https://www.netflix.com"))
				yield* publish
				yield* publish
				expect(browser.state().overlay).toBeNull()
				// Kept in Chromium on Netflix only: the tab gone on to another site asks there.
				browser.run({ _tag: "NavigateTab", id: netflix, input: "https://films.example/watch/9" })
				yield* publishUntil(
					"the tab on the film's site",
					() =>
						browser.state().tabs.find((each) => each.id === netflix)?.url ===
						"https://films.example/watch/9",
				)
				expect(engineOf(browser.state())).toBe("Chromium")
				say(browser, chromium, netflix, refused("https://films.example"))
				yield* publishUntil("the question on the next site", () => asked(browser))
			}),
		"Hybrid",
	))

it("goes on with the media of the page it left Chromium on, and of no page after", () =>
	withBrowserPlay(
		({ chromium, memory }, browser) =>
			Effect.gen(function* () {
				const tab = yield* opened(browser, "https://www.youtube.com/watch?v=film")
				const page = browser.contentsOf(tab)
				if (page === undefined) throw new Error("YouTube's tab has no page")
				chromium.emit({ _tag: "Message", id: page.id, channel: Channel.media, payload: film(42) })
				say(browser, chromium, tab, { reason: "KeysFailed", origin: "https://www.youtube.com" })
				yield* publishUntil("the question", () => asked(browser))
				answer(browser, "Once")
				yield* publishUntil("the page in WebKit", () => engineOf(browser.state()) === "WebKit")
				// Before its media tells of itself, the page in WebKit goes on to another film by itself.
				const inWebKit = browser.contentsOf(tab)
				if (inWebKit === undefined) throw new Error("The tab has no page in WebKit")
				const other = "https://www.youtube.com/watch?v=other"
				memory.emit({ _tag: "Commit", id: inWebKit.id, url: other })
				yield* publishUntil(
					"the other film",
					() => browser.state().tabs.find((each) => each.id === tab)?.url === other,
				)
				expect(engineOf(browser.state())).toBe("WebKit")
				memory.emit({ _tag: "Message", id: inWebKit.id, channel: Channel.media, payload: film(0) })
				yield* publish
				expect(memory.commands.some((command) => command.op === "mediaSeek")).toBe(false)
			}),
		"Hybrid",
	))

it("keeps Always to one site under shared hosting, and takes no word from a neighbour there", () =>
	withBrowserPlay(
		({ chromium }, browser) =>
			Effect.gen(function* () {
				const alice = yield* opened(browser, "https://alice.github.io/films/1")
				say(browser, chromium, alice, refused("https://bob.github.io"))
				yield* publish
				yield* publish
				expect(browser.state().overlay).toBeNull()
				say(browser, chromium, alice, refused("https://alice.github.io"))
				yield* publishUntil("the question", () => asked(browser))
				expect(browser.state().enginePrompt).toMatchObject({ site: "alice.github.io", always: true })
				answer(browser, "Always")
				yield* publishUntil("the page in WebKit", () => engineOf(browser.state()) === "WebKit")
				yield* opened(browser, "https://bob.github.io/")
				expect(engineOf(browser.state())).toBe("Chromium")
				yield* opened(browser, "https://alice.github.io/films/2")
				expect(engineOf(browser.state())).toBe("WebKit")
			}),
		"Hybrid",
	))

it("closes the question at a press away from it, and asks again, and asks of a split pane on screen", () =>
	withBrowserPlay(
		({ chromium }, browser) =>
			Effect.gen(function* () {
				const right = yield* opened(browser, "https://films.example/watch/1")
				const left = yield* opened(browser, "https://news.example/")
				browser.run({ _tag: "SplitWithTab", id: right, side: "Right" })
				yield* publish
				browser.run({ _tag: "SelectTab", id: left })
				yield* publish
				expect(browser.state().activeTabId).toBe(left)
				expect(browser.state().splits[0]?.tabs).toContain(right)
				// The pane beside the focused one is on screen: its failure is asked about now.
				say(browser, chromium, right, refused("https://films.example"))
				yield* publishUntil("the question of the pane", () => asked(browser))
				expect(browser.state().enginePrompt?.site).toBe("films.example")
				// A press outside, as a click meant for the page, only closes it.
				answer(browser, "Dismiss")
				yield* publishUntil("no question", () => !asked(browser))
				expect(engineOf(browser.state())).toBe("Chromium")
				say(browser, chromium, right, refused("https://films.example"))
				yield* publishUntil("the question again", () => asked(browser))
			}),
		"Hybrid",
	))

it("takes a word from the site's player on another of its hosts", () =>
	withBrowserPlay(
		({ chromium }, browser) =>
			Effect.gen(function* () {
				const tab = yield* opened(browser, "https://www.zdf.de/filme/1")
				say(browser, chromium, tab, refused("https://player.zdf.de"))
				yield* publishUntil("the question", () => asked(browser))
				expect(browser.state().enginePrompt).toMatchObject({ site: "zdf.de", always: true })
			}),
		"Hybrid",
	))

it("drops a question when its tab leaves the site, and asks nothing on its return", () =>
	withBrowserPlay(
		({ chromium }, browser) =>
			Effect.gen(function* () {
				const tab = yield* opened(browser, "https://films.example/watch/1")
				say(browser, chromium, tab, refused("https://films.example"))
				yield* publishUntil("the question", () => asked(browser))
				const at = (url: string) =>
					Effect.gen(function* () {
						browser.run({ _tag: "NavigateTab", id: tab, input: url })
						yield* publishUntil(
							url,
							() => browser.state().tabs.find((each) => each.id === tab)?.url === url,
						)
					})
				yield* at("https://news.example/")
				yield* publishUntil("no question", () => !asked(browser))
				yield* at("https://films.example/watch/2")
				yield* publish
				yield* publish
				expect(browser.state().overlay).toBeNull()
				expect(browser.state().enginePrompt).toBeUndefined()
			}),
		"Hybrid",
	))

it("names the extensions that won't run in WebKit, and offers a mixed site this time only", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			const asking = (staying: ReadonlyArray<string>, always = false): BrowserState => ({
				...sidebar(1),
				overlay: { _tag: "EnginePrompt" },
				enginePrompt: { id: EnginePromptId.make("1"), site: "youtube.com", always, staying },
			})
			const frame = Locator.text("won't run there", { exact: false })
			yield* shell.state(asking([]))
			yield* play.expect(prompt).toHaveText(/youtube\.com couldn't play in Chromium/)
			yield* play.expect(frame).toBeAbsent()
			yield* play.expect(prompt).toHaveText(/It reloads, so anything unsaved on the page is lost\./)
			yield* play.expect(button(/^Always for/)).toBeAbsent()
			yield* shell.state(asking(["1Password"]))
			yield* play
				.expect(frame)
				.toHaveText("It reloads, so anything unsaved on the page is lost. 1Password won't run there.")
			yield* shell.state(asking(["1Password", "Grammarly"]))
			yield* play
				.expect(frame)
				.toHaveText(
					"It reloads, so anything unsaved on the page is lost. 1Password and Grammarly won't run there.",
				)
			yield* shell.state(asking(["1Password", "Grammarly", "Honey", "Wappalyzer"], true))
			yield* play
				.expect(frame)
				.toHaveText(
					"It reloads, so anything unsaved on the page is lost. 1Password, Grammarly and 2 more won't run there.",
				)
			yield* play.expect(button("Always for youtube.com")).toExist()
			// A press outside, which may be a click meant for the page, only closes it; Escape, as the Not
			// Now button, asks no more. Neither opens anything, so both are taken before the buttons are armed.
			yield* play.expect(button("Not Now")).toHaveAttribute("disabled")
			yield* play.click(Locator.attr("class", "site-backdrop"))
			yield* play.keydown("document", "Escape")
			expect(shell.sent).toEqual([
				{ _tag: "AnswerEnginePrompt", id: EnginePromptId.make("1"), answer: "Dismiss" },
				{ _tag: "AnswerEnginePrompt", id: EnginePromptId.make("1"), answer: "NotNow" },
			])
		}),
	))
