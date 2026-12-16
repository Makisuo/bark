import { ShellCommand } from "@bark/protocol"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { loaded, say, type Views } from "./link-play.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

const HOUR = 60 * 60 * 1000
/** The archive's sweep runs each minute: a minute past the limit has always seen it. */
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

it("keeps a Little Arc for Arc's default 6 hours, then, at 1 hour, archives it with its page kept", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			yield* openLittle(views, browser, "https://little.example/")
			expect(browser.state().archive.littleAfter).toBe("6Hours")
			// Each minute of the test clock runs the sweep: hours of them outlast the test.
			yield* TestClock.adjust(HOUR + SWEEP)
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
			yield* TestClock.adjust(HOUR + SWEEP)
			yield* publishUntil("the idle Little Arc archived", () => browser.state().littleArcs.length === 1)
			expect(browser.state().littleArcs.map((little) => little.url)).toEqual(["https://kept.example/"])
		}),
	))

it("loads a link that asks for a tab in front in the Little Arc, and a ⌘-click's in a tab behind", () =>
	withBrowserPlay((views, browser) =>
		Effect.gen(function* () {
			const little = yield* openLittle(views, browser, "https://little.example/")
			const tabs = browser.state().tabs.length
			views.memory.emit({
				_tag: "Open",
				id: little.page,
				url: "https://blank.example/",
				disposition: "ForegroundTab",
			})
			yield* publishUntil("the link loaded in place", () =>
				views.memory.commands.some(
					(cmd) =>
						cmd.op === "navigate" &&
						cmd.id === little.page &&
						cmd.url === "https://blank.example/",
				),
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
				views.memory.commands.some(
					(cmd) =>
						cmd.op === "navigate" &&
						cmd.id === little.page &&
						cmd.url === "https://shifted.example/",
				),
			)
			expect(browser.state().overlay).toBeNull()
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

it("opens the Little Arc's Open in menu with ⇧⌘O, keeps its search, and closes it", () =>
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
