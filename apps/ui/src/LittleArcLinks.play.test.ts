import { type MediaReport, ShellCommand } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { forge, loaded, press, say, type Views } from "./link-play.ts"
import { REFUSAL_BACKOFF } from "../../shell/src/tab-lifecycle.ts"
import { publish, publishUntil, sleepThrough, withBrowserPlay } from "./test-browser-play.ts"

const HOUR = 60 * 60 * 1000
/** The archive's sweep runs each minute. */
const SWEEP = 60 * 1000

/** Opens `url` in a Little Arc with ⌥⌘, from a tab's page, and waits for its window and page. */
const openLittle = (views: Views, browser: Parameters<typeof loaded>[1], url: string) =>
	Effect.gen(function* () {
		const { link } = yield* loaded(views, browser, "https://example.com/")
		yield* link("Click", url, { alt: true, meta: true })
		const window = () =>
			views.memory.commands.findLast((cmd) => cmd.op === "window" && cmd.role === "little")
		const page = () => views.memory.commands.findLast((cmd) => cmd.op === "navigate" && cmd.url === url)
		yield* publishUntil("the Little Arc", () => window() !== undefined && page() !== undefined)
		return { window: window()!.id, page: page()!.id }
	})

/**
 * Lets `ms` go by as a Mac asleep does, then runs the archive's sweep once: no timer fires in between, so
 * the test does not wait on an hour of them.
 */
const leaveAlone = (ms: number) => sleepThrough(ms).pipe(Effect.andThen(TestClock.adjust(SWEEP)))

it("keeps a Little Arc for Arc's default 6 hours, then, at 1 hour, archives it with its page kept", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			yield* openLittle(views, browser, "https://little.example/")
			expect(browser.state().archive.littleAfter).toBe("6Hours")
			yield* leaveAlone(HOUR)
			yield* publish
			expect(browser.state().littleArcs).toHaveLength(1)
			browser.run(ShellCommand.cases.SetLittleArcArchiveAfter.make({ after: "1Hour" }))
			yield* TestClock.adjust(SWEEP)
			yield* publishUntil("the Little Arc archived", () => browser.state().littleArcs.length === 0)
			browser.runUserAction("ShowArchive", "Ui")
			yield* publishUntil("the Archive", () => browser.state().archive.tabs.length > 0)
			expect(browser.state().archive.tabs[0]).toMatchObject({
				url: "https://little.example/",
				reason: "Archived",
			})
		}),
	))

it("archives after the hour chosen in Settings, and never the Little Arc with the keyboard", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			browser.run(ShellCommand.cases.SetLittleArcArchiveAfter.make({ after: "1Hour" }))
			yield* publish
			expect(browser.state().archive.littleAfter).toBe("1Hour")
			const kept = yield* openLittle(views, browser, "https://kept.example/")
			views.memory.emit({ _tag: "Key", id: kept.window, active: true })
			yield* openLittle(views, browser, "https://idle.example/")
			yield* leaveAlone(HOUR)
			yield* publishUntil("the idle Little Arc archived", () => browser.state().littleArcs.length === 1)
			expect(browser.state().littleArcs.map((little) => little.url)).toEqual(["https://kept.example/"])
		}),
	))

it("keeps a Little Arc that plays sound or a video, or is in the middle of something, and asks again later", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			browser.run(ShellCommand.cases.SetLittleArcArchiveAfter.make({ after: "1Hour" }))
			yield* publish
			const call = yield* openLittle(views, browser, "https://call.example/")
			const film = yield* openLittle(views, browser, "https://film.example/")
			const draft = yield* openLittle(views, browser, "https://draft.example/")
			// A call: sound, and nothing the page reports.
			views.memory.emit({ _tag: "Audio", id: call.page, audible: true })
			// A muted video, playing.
			views.memory.emit({ _tag: "Message", id: film.page, channel: Channel.media, payload: playing })
			// Text typed in a form, not yet sent.
			views.memory.inUse.set(draft.page, ["Typed"])
			yield* leaveAlone(HOUR)
			yield* publish
			yield* TestClock.adjust(SWEEP)
			yield* publish
			expect(browser.state().littleArcs.map((little) => little.url)).toEqual([
				"https://call.example/",
				"https://film.example/",
				"https://draft.example/",
			])
			// The call ends, the video stops and the text is sent: the next sweep archives each of them.
			views.memory.emit({ _tag: "Audio", id: call.page, audible: false })
			views.memory.emit({
				_tag: "Message",
				id: film.page,
				channel: Channel.media,
				payload: { ...playing, playing: false },
			})
			views.memory.inUse.set(draft.page, [])
			yield* TestClock.adjust(SWEEP)
			yield* publish
			// The draft's page said it was busy a minute ago: it is not asked again so soon.
			expect(browser.state().littleArcs.map((little) => little.url)).toEqual(["https://draft.example/"])
			yield* leaveAlone(REFUSAL_BACKOFF)
			yield* publishUntil("the draft archived", () => browser.state().littleArcs.length === 0)
		}),
	))

/** A page's report of a muted video playing, as `media-page.ts` sends it. */
const playing: MediaReport = {
	title: "Film",
	artist: "",
	album: "",
	artwork: null,
	playing: true,
	canPlay: false,
	canPause: true,
	canPrevious: false,
	canNext: false,
	position: 0,
	duration: 600,
	rate: 1,
	video: true,
	lasting: true,
	pictureInPicture: false,
}

/** Whether the Little Arc's page was sent to `url`, in place. */
const loadedIn = (views: Views, page: number, url: string) =>
	views.memory.commands.some((cmd) => cmd.op === "navigate" && cmd.id === page && cmd.url === url)

/** A person's click on a target=_blank link in the Little Arc's page: the engine asks for a tab in front. */
const clickBlank = (views: Views, page: number, url: string, top = true) =>
	Effect.gen(function* () {
		yield* forge(views, page)("Hover", url, {}, top)
		// The press comes a moment before the click it begins.
		yield* press(views, page)()
		yield* publish
		views.memory.emit({ _tag: "Open", id: page, url, disposition: "ForegroundTab" })
		yield* publish
	})

it("loads a person's target=_blank click in the Little Arc, and a ⌘-click's and a ⇧-click's as Arc does", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const little = yield* openLittle(views, browser, "https://little.example/")
			const tabs = browser.state().tabs.length
			yield* clickBlank(views, little.page, "https://blank.example/")
			yield* publishUntil("the link loaded in place", () =>
				loadedIn(views, little.page, "https://blank.example/"),
			)
			expect(browser.state().tabs).toHaveLength(tabs)
			expect(
				views.memory.commands.filter((cmd) => cmd.op === "window" && cmd.role === "little"),
			).toHaveLength(1)
			views.memory.emit({
				_tag: "Open",
				id: little.page,
				url: "https://behind.example/",
				disposition: "BackgroundTab",
			})
			yield* publishUntil("a tab behind", () =>
				browser.state().tabs.some((each) => each.url === "https://behind.example/"),
			)
			// A ⇧-click loads in place too, as Arc's does.
			yield* say(views, little.page)("Click", "https://shifted.example/", { shift: true })
			yield* publishUntil("the ⇧-clicked link loaded in place", () =>
				loadedIn(views, little.page, "https://shifted.example/"),
			)
			expect(browser.state().overlay).toBeNull()
		}),
	))

it("keeps the Little Arc's page for what a script opens, which may wait on it, and opens it in the main window", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const little = yield* openLittle(views, browser, "https://shop.example/checkout")
			// A payment's 3-D Secure step: window.open from the page's script, with nobody's click on a link.
			views.memory.emit({
				_tag: "Open",
				id: little.page,
				url: "https://bank.example/3ds",
				disposition: "ForegroundTab",
			})
			yield* publishUntil("a tab in the main window", () =>
				browser.state().tabs.some((each) => each.url === "https://bank.example/3ds"),
			)
			expect(loadedIn(views, little.page, "https://bank.example/3ds")).toBe(false)
			// Pressed on a button, not the link: Linux's Chromium says a tab in front for every popup.
			yield* forge(views, little.page)("Hover", "", {})
			yield* press(views, little.page)()
			yield* publish
			views.memory.emit({
				_tag: "Open",
				id: little.page,
				url: "https://accounts.example/sign-in",
				disposition: "ForegroundTab",
			})
			yield* publishUntil("the sign-in in the main window", () =>
				browser.state().tabs.some((each) => each.url === "https://accounts.example/sign-in"),
			)
			expect(browser.state().littleArcs).toHaveLength(1)
			expect(loadedIn(views, little.page, "https://accounts.example/sign-in")).toBe(false)
		}),
	))

it("opens an iframe's links, ⇧-clicked or target=_blank, in the main window, never over the Little Arc's page", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const little = yield* openLittle(views, browser, "https://docs.example/")
			yield* clickBlank(views, little.page, "https://framed.example/", false)
			yield* publishUntil("the iframe's link in the main window", () =>
				browser.state().tabs.some((each) => each.url === "https://framed.example/"),
			)
			yield* press(views, little.page)({ shift: true })
			yield* publish
			yield* forge(views, little.page)("Click", "https://framed-shift.example/", { shift: true }, false)
			yield* publishUntil("the iframe's ⇧-click in the main window", () =>
				browser.state().tabs.some((each) => each.url === "https://framed-shift.example/"),
			)
			expect(loadedIn(views, little.page, "https://framed.example/")).toBe(false)
			expect(loadedIn(views, little.page, "https://framed-shift.example/")).toBe(false)
		}),
	))

/** A second profile, beside the first, with the first still on screen. */
const secondProfile = (browser: Parameters<typeof loaded>[1]) =>
	Effect.gen(function* () {
		const first = browser.state().activeProfileId
		browser.runUserAction("NewProfile", "Ui")
		yield* publishUntil("the second profile", () => browser.state().profiles.length === 2)
		browser.run({ _tag: "CloseOverlay" })
		browser.run({ _tag: "SelectProfile", id: first })
		// The profile's editor animates away: nothing on the page is clicked through it.
		yield* TestClock.adjust(1_000)
		yield* publish
		return browser.state().profiles.find((each) => each.id !== first)!.id
	})

it("opens the Little Arc's Open in menu with ⇧⌘O, keeps its search, and closes it, a click on the page or the window left closing it too", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const little = yield* openLittle(views, browser, "https://little.example/")
			views.memory.emit({ _tag: "Key", id: little.window, active: true })
			const id = browser.state().littleArcs[0]!.id
			browser.runUserAction("OpenLittleArcIn", "Menu")
			yield* publishUntil("the menu", () => browser.state().littleArcs[0]?.move !== null)
			expect(browser.state().littleArcs[0]?.move).toEqual({ search: "" })
			browser.run(ShellCommand.cases.SearchLittleArcMove.make({ id, search: "work" }))
			yield* publish
			expect(browser.state().littleArcs[0]?.move).toEqual({ search: "work" })
			// ⇧⌘O again closes it, as its ⌄ does.
			browser.runUserAction("OpenLittleArcIn", "Menu")
			yield* publishUntil("the menu closed", () => browser.state().littleArcs[0]?.move === null)
			browser.run(ShellCommand.cases.ShowLittleArcMove.make({ id, shown: true }))
			yield* publish
			browser.run(ShellCommand.cases.ShowLittleArcMove.make({ id, shown: false }))
			yield* publish
			expect(browser.state().littleArcs[0]?.move).toBeNull()
			// A click on the page closes it, as a click outside any menu does.
			browser.runUserAction("OpenLittleArcIn", "Menu")
			yield* publishUntil("the menu", () => browser.state().littleArcs[0]?.move !== null)
			yield* press(views, little.page)()
			yield* publishUntil(
				"the menu closed by a click",
				() => browser.state().littleArcs[0]?.move === null,
			)
			// So does the window going behind another.
			browser.runUserAction("OpenLittleArcIn", "Menu")
			yield* publishUntil("the menu", () => browser.state().littleArcs[0]?.move !== null)
			views.memory.emit({ _tag: "Key", id: little.window, active: false })
			yield* publishUntil(
				"the menu closed by the window",
				() => browser.state().littleArcs[0]?.move === null,
			)
		}),
	))

it("moves a Little Arc to another profile as the link it opened, in that profile's Today tabs", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const other = yield* secondProfile(browser)
			const little = yield* openLittle(views, browser, "https://little.example/start")
			// The page went on by itself (a sign-in's redirect), with nothing to go back to.
			views.memory.emit({
				_tag: "Commit",
				id: little.page,
				url: "https://login.example/sso?state=x",
				entry: "Replace",
			})
			yield* publishUntil("the page redirected", () =>
				browser.state().littleArcs.some((each) => each.url === "https://login.example/sso?state=x"),
			)
			const id = browser.state().littleArcs[0]!.id
			browser.run(ShellCommand.cases.ShowLittleArcMove.make({ id, shown: true }))
			browser.run(ShellCommand.cases.MoveLittleArc.make({ id, profile: other }))
			yield* publishUntil("the Little Arc gone", () => browser.state().littleArcs.length === 0)
			// The profile it moved to comes on screen, with the link the Little Arc opened as its tab.
			expect(browser.state().activeProfileId).toBe(other)
			expect(browser.state().tabs.map((tab) => [tab.url, tab.zone])).toContainEqual([
				"https://little.example/start",
				"Today",
			])
		}),
	))
