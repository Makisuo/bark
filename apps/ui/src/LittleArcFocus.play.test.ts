import { LinkDestination, ShellCommand } from "@bark/protocol"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import type { Browser } from "../../shell/src/browser.ts"
import { memoryBrowser, volatileProfiles } from "../../shell/src/engine/portable/test-browser.ts"
import { linkInbox } from "../../shell/src/links.ts"
import type { Views } from "./link-play.ts"
import { publish, publishUntil, sleepThrough, withBrowserPlay } from "./test-browser-play.ts"

// The app a Little Arc's link came from gets the focus back once the Little Arc closes. The shell says when
// (`giveFocusBack`), to a stand-in for the macOS host here; whether that app is still there to go back to is
// the host's to say (`SourceApp.swift`, `source-app.test.ts`).

const MAIL = "501:1"
const CHAT = "502:1"
const HOUR = 60 * 60 * 1000
/** The archive's sweep runs each minute. */
const SWEEP = 60 * 1000

/** What a step may fail with or need: publishing settles the UI. */
type Step<A = void> = Effect.Effect<A, Effect.Error<typeof publish>, Effect.Services<typeof publish>>

type Steps = (at: {
	readonly views: Views
	readonly browser: Browser["Service"]
	/** The apps the host was asked to give the focus back to, in order. */
	readonly given: () => ReadonlyArray<string>
	/** A window takes the keyboard from whichever had it, as AppKit says it: the last one's loss first. */
	readonly focus: (window: number) => Step
	/** Bark's windows lose the keyboard: another app is in front, or nothing of Bark's is. */
	readonly blur: Step
	/** Hands Bark `url` from the app `from`, as the host does. */
	readonly deliver: (url: string, from?: string) => void
	/** The last Little Arc's window, once `open` made it or Bark did. */
	readonly little: () => number | undefined
	/** Opens `url` in a Little Arc, from the app `from`, with the keyboard; its window. */
	readonly open: (url: string, from?: string) => Step<number>
	readonly main: () => number
}) => Step

const givenIn = (views: Views) => () =>
	views.memory.commands.flatMap((cmd) => (cmd.op === "giveFocusBack" ? [cmd.app] : []))

const withSource = (steps: Steps) => {
	const inbox = linkInbox()
	return withBrowserPlay(
		(views, browser) => {
			const { memory } = views
			let key: number | undefined
			const blur = Effect.suspend(() => {
				if (key !== undefined) memory.emit({ _tag: "Key", id: key, active: false })
				key = undefined
				return publish
			})
			const focus = (window: number) =>
				blur.pipe(
					Effect.andThen(
						Effect.suspend(() => {
							memory.emit({ _tag: "Key", id: window, active: true })
							key = window
							return publish
						}),
					),
				)
			const windows = () =>
				memory.commands.flatMap((cmd) =>
					cmd.op === "window" && cmd.role === "little" ? [cmd.id] : [],
				)
			const main = () => {
				const window = memory.commands.find((cmd) => cmd.op === "window" && cmd.role === "main")
				if (window === undefined) throw new Error("No main window")
				return window.id
			}
			const open = (url: string, from?: string) =>
				Effect.gen(function* () {
					const before = windows().length
					inbox.deliver(url, from)
					yield* publishUntil("the Little Arc", () => windows().length === before + 1)
					const window = windows().at(-1)!
					yield* focus(window)
					return window
				})
			return steps({
				views,
				browser,
				given: givenIn(views),
				focus,
				blur,
				deliver: inbox.deliver,
				little: () => windows().at(-1),
				open,
				main,
			})
		},
		"Memory",
		{
			runtime: memoryBrowser({ storage: volatileProfiles }, inbox),
			// Open in Bark moves the page at once, rather than growing on the display's time.
			desktop: { prefersReducedMotion: () => true },
		},
	)
}

const gone = (browser: Browser["Service"], left = 0) =>
	publishUntil("the Little Arc gone", () => browser.state().littleArcs.length === left)

it("gives the focus back to the link's app as the Little Arc's close button closes it, before its window goes", () =>
	withSource(({ views, browser, given, open }) =>
		Effect.gen(function* () {
			const window = yield* open("https://example.com/read", MAIL)
			expect(given()).toEqual([])
			views.memory.emit({ _tag: "Close", id: window })
			yield* gone(browser)
			expect(given()).toEqual([MAIL])
			// The host hears it first: once the window is gone, macOS would put Bark's main window in front.
			const said = views.memory.commands.filter(
				(cmd) => (cmd.op === "giveFocusBack" || cmd.op === "close") && cmd.id === window,
			)
			expect(said.map((cmd) => cmd.op)).toEqual(["giveFocusBack", "close"])
		}),
	))

it("gives the focus back on ⌘W", () =>
	withSource(({ browser, given, open }) =>
		Effect.gen(function* () {
			yield* open("https://example.com/read", MAIL)
			browser.runUserAction("CloseTab", "Menu")
			yield* gone(browser)
			expect(given()).toEqual([MAIL])
		}),
	))

it("gives the focus back as the page closes itself", () =>
	withSource(({ views, browser, given, open }) =>
		Effect.gen(function* () {
			yield* open("https://example.com/signed-in", MAIL)
			const page = views.memory.commands.findLast(
				(cmd) => cmd.op === "navigate" && cmd.url === "https://example.com/signed-in",
			)!
			views.memory.emit({ _tag: "Close", id: page.id })
			yield* gone(browser)
			expect(given()).toEqual([MAIL])
		}),
	))

it("asks for the focus to go back as the archive closes it, no other window of Bark's having taken the keyboard", () =>
	withSource(({ browser, given, open, blur }) =>
		Effect.gen(function* () {
			browser.run(ShellCommand.cases.SetLittleArcArchiveAfter.make({ after: "1Hour" }))
			yield* open("https://example.com/read", MAIL)
			yield* blur
			yield* sleepThrough(HOUR)
			yield* TestClock.adjust(SWEEP)
			yield* gone(browser)
			expect(given()).toEqual([MAIL])
		}),
	))

it("gives the focus back though the main window had the keyboard as Bark came forward, before the Little Arc", () =>
	withSource(({ browser, given, open, focus, main }) =>
		Effect.gen(function* () {
			yield* focus(main())
			yield* open("https://example.com/read", MAIL)
			browser.runUserAction("CloseTab", "Menu")
			yield* gone(browser)
			expect(given()).toEqual([MAIL])
		}),
	))

it("gives the focus back though macOS made the main window key as it brought Bark forward for the link", () => {
	const inbox = linkInbox()
	return withBrowserPlay(
		(views, browser) =>
			Effect.gen(function* () {
				const { memory } = views
				const window = (role: "main" | "little") =>
					memory.commands.findLast((cmd) => cmd.op === "window" && cmd.role === role)
				inbox.deliver("https://example.com/read", MAIL)
				yield* publishUntil("the Little Arc", () => window("little") !== undefined)
				const main = window("main")!.id
				const little = window("little")!.id
				// Said after the Little Arc is made, before it is shown.
				memory.emit({ _tag: "Key", id: main, active: true })
				memory.emit({ _tag: "Key", id: main, active: false })
				memory.emit({ _tag: "Key", id: little, active: true })
				yield* publish
				browser.runUserAction("CloseTab", "Menu")
				yield* gone(browser)
				expect(givenIn(views)()).toEqual([MAIL])
			}),
		"Memory",
		{ runtime: memoryBrowser({ storage: volatileProfiles }, inbox) },
	)
})

it("gives the focus back for the link that launched Bark, whose Little Arc opens in front of the main window", () => {
	const inbox = linkInbox()
	inbox.deliver("https://example.com/read", MAIL)
	return withBrowserPlay(
		(views, browser) =>
			Effect.gen(function* () {
				const { commands, emit } = views.memory
				const window = (role: "main" | "little") =>
					commands.find((cmd) => cmd.op === "window" && cmd.role === role)?.id
				const shown = () => commands.flatMap((cmd) => (cmd.op === "show" ? [cmd.id] : []))
				yield* publishUntil("the Little Arc", () => shown().includes(window("little") ?? -1))
				expect(shown()).toEqual([window("main"), window("little")])
				// The keyboard goes as the windows were shown.
				for (const id of shown()) emit({ _tag: "Key", id, active: true })
				yield* publish
				browser.runUserAction("CloseTab", "Menu")
				yield* gone(browser)
				expect(givenIn(views)()).toEqual([MAIL])
			}),
		"Memory",
		{ runtime: memoryBrowser({ storage: volatileProfiles }, inbox) },
	)
})

it("gives the focus back after a visit to the app and back, and after a tab opened behind", () =>
	withSource(({ views, browser, given, open, focus, blur }) =>
		Effect.gen(function* () {
			const window = yield* open("https://example.com/read", MAIL)
			yield* blur
			yield* focus(window)
			const page = views.memory.commands.findLast(
				(cmd) => cmd.op === "navigate" && cmd.url === "https://example.com/read",
			)!
			views.memory.emit({
				_tag: "Open",
				id: page.id,
				url: "https://behind.example/",
				disposition: "BackgroundTab",
			})
			yield* publishUntil("a tab behind", () =>
				browser.state().tabs.some((tab) => tab.url === "https://behind.example/"),
			)
			browser.runUserAction("CloseTab", "Menu")
			yield* gone(browser)
			expect(given()).toEqual([MAIL])
		}),
	))

it("keeps the focus in Bark once its main window took the keyboard, though the Little Arc had it again", () =>
	withSource(({ browser, given, open, focus, main }) =>
		Effect.gen(function* () {
			const window = yield* open("https://example.com/read", MAIL)
			yield* focus(main())
			yield* focus(window)
			browser.runUserAction("CloseTab", "Menu")
			yield* gone(browser)
			expect(given()).toEqual([])
		}),
	))

it("keeps the focus in Bark as the archive closes a Little Arc left for the main window", () =>
	withSource(({ browser, given, open, focus, main }) =>
		Effect.gen(function* () {
			browser.run(ShellCommand.cases.SetLittleArcArchiveAfter.make({ after: "1Hour" }))
			yield* open("https://example.com/read", MAIL)
			yield* focus(main())
			yield* sleepThrough(HOUR)
			yield* TestClock.adjust(SWEEP)
			yield* gone(browser)
			expect(given()).toEqual([])
		}),
	))

it("keeps the focus in Bark as Open in Bark or ⌘O moves the page into the main window", () =>
	withSource(({ browser, given, open }) =>
		Effect.gen(function* () {
			yield* open("https://example.com/button", MAIL)
			const { id } = browser.state().littleArcs[0]!
			browser.run(ShellCommand.cases.OpenLittleArcInWindow.make({ id }))
			yield* gone(browser)
			yield* open("https://example.com/keys", CHAT)
			browser.runUserAction("OpenInTab", "Menu")
			yield* gone(browser)
			expect(browser.state().tabs.map((tab) => tab.url)).toEqual(
				expect.arrayContaining(["https://example.com/button", "https://example.com/keys"]),
			)
			expect(given()).toEqual([])
		}),
	))

it("keeps the focus in Bark as Open in moves the page to another profile", () =>
	withSource(({ browser, given, open }) =>
		Effect.gen(function* () {
			const first = browser.state().activeProfileId
			browser.runUserAction("NewProfile", "Ui")
			yield* publishUntil("the second profile", () => browser.state().profiles.length === 2)
			browser.run(ShellCommand.cases.CloseOverlay.make({}))
			const other = browser.state().profiles.find((each) => each.id !== first)!.id
			browser.run(ShellCommand.cases.SelectProfile.make({ id: first }))
			yield* open("https://example.com/read", MAIL)
			const { id } = browser.state().littleArcs[0]!
			browser.run(ShellCommand.cases.MoveLittleArc.make({ id, profile: other }))
			yield* gone(browser)
			expect(browser.state().activeProfileId).toBe(other)
			expect(given()).toEqual([])
		}),
	))

it("gives each of several Little Arcs' own app the focus back, but not from one another took the keyboard from", () =>
	withSource(({ browser, given, open, focus, blur }) =>
		Effect.gen(function* () {
			const mail = yield* open("https://example.com/mail", MAIL)
			yield* blur
			yield* open("https://example.com/chat", CHAT)
			browser.runUserAction("CloseTab", "Menu")
			yield* gone(browser, 1)
			expect(given()).toEqual([CHAT])
			// The first Little Arc lost the keyboard to the second: closing it stays in Bark.
			yield* focus(mail)
			browser.runUserAction("CloseTab", "Menu")
			yield* gone(browser)
			expect(given()).toEqual([CHAT])
			// A new one starts afresh.
			yield* open("https://example.com/again", MAIL)
			browser.runUserAction("CloseTab", "Menu")
			yield* gone(browser)
			expect(given()).toEqual([CHAT, MAIL])
		}),
	))

it("gives nothing back for a Little Arc Bark opened itself, nor for a link whose app the host did not say", () =>
	withSource(({ browser, given, open, focus, little, main }) =>
		Effect.gen(function* () {
			// A Little Arc from another app is open, and its app is not the next one's.
			yield* open("https://example.com/mail", MAIL)
			yield* focus(main())
			browser.run(ShellCommand.cases.ShowPrivacyPolicy.make({}))
			yield* publishUntil("Bark's own Little Arc", () => browser.state().littleArcs.length === 2)
			yield* focus(little()!)
			browser.runUserAction("CloseTab", "Menu")
			yield* gone(browser, 1)
			yield* open("https://example.com/menu")
			browser.runUserAction("CloseTab", "Menu")
			yield* gone(browser, 1)
			expect(given()).toEqual([])
		}),
	))

it("gives nothing back for a link that opens in the main window, its tab closed", () =>
	withSource(({ browser, given, deliver, focus, little, main }) =>
		Effect.gen(function* () {
			browser.run(
				ShellCommand.cases.SetLinkRouteFallback.make({
					destination: LinkDestination.cases.MostRecent.make({}),
				}),
			)
			yield* publish
			const linked = () => browser.state().tabs.some((tab) => tab.url === "https://example.com/tab")
			deliver("https://example.com/tab", MAIL)
			yield* publishUntil("the link's tab", linked)
			yield* focus(main())
			browser.runUserAction("CloseTab", "Menu")
			yield* publishUntil("the tab closed", () => !linked())
			expect(little()).toBeUndefined()
			expect(given()).toEqual([])
		}),
	))

it("gives nothing back for a Little Arc that never had the keyboard, as in an agent's hidden Bark", () =>
	withSource(({ views, browser, given, deliver, little }) =>
		Effect.gen(function* () {
			deliver("https://example.com/read", MAIL)
			yield* publishUntil("the Little Arc", () => little() !== undefined)
			views.memory.emit({ _tag: "Close", id: little()! })
			yield* gone(browser)
			expect(given()).toEqual([])
		}),
	))
