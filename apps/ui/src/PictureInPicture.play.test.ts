import type { TabId } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import type { Browser } from "../../shell/src/browser.ts"
import type { memoryEngine } from "../../shell/src/engine/portable/memory.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

type Memory = ReturnType<typeof memoryEngine>

/** A host that floats videos, and says when Bark stops being the active app, as the macOS one does. */
const macOS = { features: ["PictureInPicture"], desktop: { reportsAppResignation: true } } as const

/** The main display, a second one to its right, and Bark's window filling the main one under the menu bar. */
const main = { x: 0, y: 0, width: 1728, height: 1117 }
const second = { x: 1728, y: 0, width: 1920, height: 1080 }
const frame = { x: 0, y: 33, width: 1728, height: 1084 }

/** Another app's window in front of Bark's. */
const app = (rect: typeof main, owner = "Finder", layer = 0) => ({
	frame: rect,
	alpha: 1,
	layer,
	owner,
	own: false,
})

/**
 * Pages that answer Picture in Picture's scripts (`media.ts`) as a playing video does: the automatic one
 * floats it, taking it out puts it back. Says which ran, page by page.
 */
const videoPages = (memory: Memory) => {
	memory.answerScripts(({ code }) =>
		code.includes("requestPictureInPicture")
			? "Entered"
			: code.includes("exitPictureInPicture")
				? "Exited"
				: "None",
	)
	const ran = (kind: "Float" | "Land", page?: number) =>
		memory.scripts.filter(
			(each) =>
				(page === undefined || each.id === page) &&
				(kind === "Float"
					? each.code.includes("requestPictureInPicture") &&
						each.code.includes("clientWidth >= 200")
					: !each.code.includes("requestPictureInPicture") &&
						each.code.includes("exitPictureInPicture")),
		).length
	return { floated: (page?: number) => ran("Float", page), landed: (page?: number) => ran("Land", page) }
}

const pageOf = (browser: Browser["Service"], id: TabId) => {
	const page = browser.contentsOf(id)
	if (page === undefined) throw new Error("The tab has no page")
	return page.id
}

const mainWindow = (memory: Memory) => {
	const window = memory.commands.find((each) => each.op === "window" && each.role === "main")
	if (window === undefined) throw new Error("No main window")
	return window.id
}

/** A tab on screen playing a video with sound, and Bark's window. */
const playingVideo = (memory: Memory, browser: Browser["Service"]) =>
	Effect.gen(function* () {
		const tab = browser.openTab("https://video.example/", true, "Today")
		yield* publish
		const page = pageOf(browser, tab)
		memory.emit({ _tag: "Audio", id: page, audible: true })
		yield* publish
		return { tab, page, window: mainWindow(memory) }
	})

/** Bark stops being the active app: its window loses the keys, and the app resigns. */
const leaveBark = (memory: Memory, window: number) =>
	Effect.gen(function* () {
		memory.emit({ _tag: "Key", id: window, active: false })
		memory.emit({ _tag: "Resigned", id: 0 })
		yield* publish
	})

const looks = (memory: Memory, window: number) =>
	memory.commands.filter((each) => each.op === "sight" && each.id === window).length

/** The window server's answer to the last look. */
const answer = (
	memory: Memory,
	window: number,
	inFront: ReadonlyArray<ReturnType<typeof app>>,
	rest: { onScreen?: boolean; hidden?: boolean } = {},
) =>
	Effect.gen(function* () {
		memory.emit({
			_tag: "Sight",
			id: window,
			onScreen: rest.onScreen ?? true,
			hidden: rest.hidden ?? false,
			frame,
			inFront,
			displays: [main, second],
		})
		yield* publish
	})

// Bark's bug: clicking the Finder on a second display floated the video of a window still in sight.
it("keeps a video in its page while Bark's window is in sight, and floats it once another app covers it", () =>
	withBrowserPlay(
		({ memory }, browser) =>
			Effect.gen(function* () {
				const pages = videoPages(memory)
				const { page, window } = yield* playingVideo(memory, browser)
				yield* leaveBark(memory, window)
				expect(looks(memory, window)).toBe(1)
				// The Finder on the second display, and Notification Centre over the whole of the main one.
				yield* answer(memory, window, [app(second), app(main, "Notification Center", 21)])
				expect(pages.floated()).toBe(0)
				// A small window over Bark's (Messages): still in sight.
				yield* TestClock.adjust("300 millis")
				expect(looks(memory, window)).toBe(2)
				yield* answer(memory, window, [app({ x: 300, y: 200, width: 500, height: 400 }, "Messages")])
				expect(pages.floated()).toBe(0)
				// A tiling window manager leaves an 8 pt strip of it: nothing watched through.
				yield* TestClock.adjust("500 millis")
				expect(looks(memory, window)).toBe(3)
				yield* answer(memory, window, [app({ ...main, y: frame.y + 8 }, "Terminal")])
				expect(pages.floated(page)).toBe(1)
				// No more looks once it floated.
				yield* TestClock.adjust("6 seconds")
				expect(looks(memory, window)).toBe(3)
				// Back in Bark, the video comes home.
				memory.emit({ _tag: "Key", id: window, active: true })
				yield* publishUntil("the video back in its page", () => pages.landed(page) === 1)
			}),
		"Memory",
		macOS,
	))

// Hiding Bark is not leaving its tab.
it("keeps the video in its page when Bark is hidden with ⌘H", () =>
	withBrowserPlay(
		({ memory }, browser) =>
			Effect.gen(function* () {
				const pages = videoPages(memory)
				const { window } = yield* playingVideo(memory, browser)
				yield* leaveBark(memory, window)
				yield* answer(memory, window, [], { onScreen: false, hidden: true })
				yield* TestClock.adjust("6 seconds")
				expect(pages.floated()).toBe(0)
				// It stopped looking: a hidden app's window stays off screen until Bark is back.
				expect(looks(memory, window)).toBe(1)
			}),
		"Memory",
		macOS,
	))

it("stops looking once Bark is back, and floats the video when the window server twice does not answer", () =>
	withBrowserPlay(
		({ memory }, browser) =>
			Effect.gen(function* () {
				const pages = videoPages(memory)
				const { page, window } = yield* playingVideo(memory, browser)
				yield* leaveBark(memory, window)
				// Back in Bark before the next look: no more looks, nothing floats.
				memory.emit({ _tag: "Key", id: window, active: true })
				yield* publish
				yield* TestClock.adjust("6 seconds")
				expect(looks(memory, window)).toBe(1)
				expect(pages.floated()).toBe(0)
				// Left again, and a look goes unanswered: a slow window server is asked again, not believed gone.
				yield* leaveBark(memory, window)
				expect(looks(memory, window)).toBe(2)
				yield* TestClock.adjust("1 second")
				yield* publish
				expect(pages.floated()).toBe(0)
				yield* TestClock.adjust("300 millis")
				expect(looks(memory, window)).toBe(3)
				// The next goes unanswered too: the window is taken to be out of sight.
				yield* TestClock.adjust("1 second")
				yield* publishUntil("the video floating", () => pages.floated(page) === 1)
			}),
		"Memory",
		macOS,
	))

// Fable's review of #90: an app gone to after the first looks, or shown late, covers Bark then.
it("keeps looking while Bark is not the active app, and floats the video once a later app covers the window", () =>
	withBrowserPlay(
		({ memory }, browser) =>
			Effect.gen(function* () {
				const pages = videoPages(memory)
				const { page, window } = yield* playingVideo(memory, browser)
				yield* leaveBark(memory, window)
				// An editor beside Bark: every look of the first five seconds finds the window in sight.
				const beside = app({ x: 1200, y: 33, width: 528, height: 1084 }, "Zed")
				yield* answer(memory, window, [beside])
				for (const wait of [
					"300 millis",
					"500 millis",
					"800 millis",
					"1400 millis",
					"2 seconds",
				] as const) {
					yield* TestClock.adjust(wait)
					yield* answer(memory, window, [beside])
				}
				expect(looks(memory, window)).toBe(6)
				expect(pages.floated()).toBe(0)
				// Later, another app comes over the whole of it.
				yield* TestClock.adjust("5 seconds")
				expect(looks(memory, window)).toBe(7)
				yield* answer(memory, window, [app(main, "Mail")])
				yield* publishUntil("the video floating", () => pages.floated(page) === 1)
			}),
		"Memory",
		macOS,
	))

// A minimized window is out of sight.
it("floats the video of a window sent to the Dock, and takes it back on return", () =>
	withBrowserPlay(
		({ memory }, browser) =>
			Effect.gen(function* () {
				const pages = videoPages(memory)
				const { page, window } = yield* playingVideo(memory, browser)
				memory.emit({ _tag: "Minimized", id: window, value: true })
				yield* publishUntil("the video floating", () => pages.floated(page) === 1)
				memory.emit({ _tag: "Minimized", id: window, value: false })
				memory.emit({ _tag: "Key", id: window, active: true })
				yield* publishUntil("the video back in its page", () => pages.landed(page) === 1)
			}),
		"Memory",
		macOS,
	))

// Arc floats a video left for another tab, not for another space.
it("floats a video left for another tab, and not for another profile", () =>
	withBrowserPlay(
		({ memory }, browser) =>
			Effect.gen(function* () {
				const pages = videoPages(memory)
				const { tab, page } = yield* playingVideo(memory, browser)
				const personal = browser.state().activeProfileId
				browser.runUserAction("NewProfile", "Ui")
				yield* publishUntil("the second profile", () => browser.state().activeProfileId !== personal)
				browser.run({ _tag: "CloseOverlay" })
				yield* publish
				expect(pages.floated(page)).toBe(0)
				// Back in its profile, and left for another tab there.
				browser.run({ _tag: "SelectProfile", id: personal })
				yield* publish
				expect(browser.activeTabId()).toBe(tab)
				browser.openTab("https://other.example/", true, "Today")
				yield* publishUntil("the video floating", () => pages.floated(page) === 1)
			}),
		"Memory",
		macOS,
	))

// A WebKit video and a Chromium one floated side by side.
it("keeps one video in Picture in Picture across engines, and leaves Chromium's own to Chromium", () =>
	withBrowserPlay(
		({ memory, chromium }, browser) =>
			Effect.gen(function* () {
				// WebKit's pages are the host's memory's here, and Chromium's its own.
				const pages = videoPages(memory)
				videoPages(chromium)
				const film = browser.openTab("https://www.netflix.com/watch/1", false, "Today")
				const clip = browser.openTab("https://clips.example/", false, "Today")
				const talk = browser.openTab("https://talks.example/", false, "Today")
				browser.openTab("https://work.example/", true, "Today")
				yield* publish
				const floats = (id: TabId, pictureInPicture: boolean) =>
					(id === film ? memory : chromium).emit({
						_tag: "Message",
						id: pageOf(browser, id),
						channel: Channel.frameMedia,
						payload: { frame: "player", lasting: true, pictureInPicture },
					})
				floats(film, true)
				yield* publish
				expect(pages.landed()).toBe(0)
				// A Chromium video floats: WebKit's goes back into its page.
				floats(clip, true)
				yield* publish
				yield* publishUntil("the WebKit video back", () => pages.landed(pageOf(browser, film)) === 1)
				floats(film, false)
				// Another Chromium video: Chromium swaps its own player, and Bark does nothing.
				floats(talk, true)
				yield* publish
				expect(chromium.scripts.some((each) => each.code.includes("exitPictureInPicture"))).toBe(
					false,
				)
				expect(pages.landed()).toBe(1)
			}),
		"Hybrid",
		macOS,
	))
