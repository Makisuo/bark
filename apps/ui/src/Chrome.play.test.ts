import { PageProblem, type BrowserState, type NowPlaying } from "@bark/protocol"
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { App } from "./App.ts"
import { selected, sidebar } from "./rune/fixture.ts"
import { runPlay } from "./test-play.ts"
import { TestShell, testBrowser } from "./test-shell.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })

const mountChrome = Effect.gen(function* () {
	const shell = yield* TestShell
	const play = yield* HtmlPlay.make(App, {})
	const show = (state: BrowserState) => shell.state(state).pipe(Effect.andThen(TestHost.settle))
	return { shell, play, show }
})

it("controls an offscreen media tab and reflects the shell's playback state", () =>
	runPlay(
		Effect.gen(function* () {
			const { shell, play, show } = yield* mountChrome
			const state = sidebar(3)
			const tab = state.tabs[1]!
			const player: NowPlaying = {
				tabId: tab.id,
				title: "Morning Edition",
				artist: "Public Radio",
				site: "example.org",
				artwork: null,
				favicon: null,
				playing: true,
				muted: false,
				canPrevious: false,
				canNext: true,
				position: 0,
				positionAt: 0,
				duration: null,
				rate: 1,
				video: false,
			}
			const other = { ...player, tabId: state.tabs[2]!.id, title: "Evening News" }
			yield* show({ ...state, nowPlaying: [player, other] })
			const group = HtmlLocator.role("group", { name: player.title })
			const control = (name: string) => Locator.inside(group, button(name))
			yield* play.expect(HtmlLocator.role("group", { name: "Now Playing, 2 tabs" })).toExist()
			yield* play.expect(control("Previous Track")).toHaveAttribute("disabled")
			yield* play.click(control("Next Track"))
			yield* play.click(control("Pause"))

			yield* show({ ...state, nowPlaying: [{ ...player, playing: false, muted: true }, other] })
			yield* play.expect(control("Pause")).toBeAbsent()
			yield* play.click(control("Play"))
			yield* play.click(control("Unmute"))
			yield* play.click(control("Close Player"))
			yield* show({ ...state, nowPlaying: [other] })
			yield* play.expect(group).toBeAbsent()
			yield* play.expect(HtmlLocator.role("group", { name: other.title })).toExist()
			expect(shell.sent).toEqual([
				{ _tag: "ControlMedia", id: tab.id, action: "NextTrack" },
				{ _tag: "ControlMedia", id: tab.id, action: "Pause" },
				{ _tag: "ControlMedia", id: tab.id, action: "Play" },
				{ _tag: "ToggleTabMuted", id: tab.id },
				{ _tag: "DismissMedia", id: tab.id },
			])
		}),
	))

it("leaves Picture in Picture to the menu (⌥⌘P) in a sidebar too narrow for the player's row", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, show } = yield* mountChrome
			const state = sidebar(2)
			const video: NowPlaying = {
				tabId: state.tabs[1]!.id,
				title: "Launch Stream",
				artist: "",
				site: "example.org",
				artwork: null,
				favicon: null,
				playing: true,
				muted: false,
				canPrevious: false,
				canNext: false,
				position: 0,
				positionAt: 0,
				duration: 120,
				rate: 1,
				video: true,
			}
			const pip = Locator.inside(
				HtmlLocator.role("group", { name: video.title }),
				button("Picture in Picture"),
			)
			yield* show({ ...state, sidebarWidth: 260, nowPlaying: [video] })
			yield* play.expect(pip).toExist()
			yield* show({ ...state, sidebarWidth: 180, nowPlaying: [video] })
			yield* play.expect(pip).toBeAbsent()
			yield* play.expect(button("Mute")).toExist()
		}),
	))

it("offers to retry the failed tab and clears the alert when it recovers", () =>
	runPlay(
		Effect.gen(function* () {
			const { shell, play, show } = yield* mountChrome
			const state = sidebar(1)
			const tab = state.tabs[0]!
			const problem = PageProblem.cases.LoadFailed.make({
				code: -105,
				description: "ERR_NAME_NOT_RESOLVED",
			})
			yield* show(selected({ ...state, tabs: [{ ...tab, problem }] }, tab.id))
			const alert = HtmlLocator.role("alert")
			yield* play.expect(alert).toExist()
			yield* play.expect(HtmlLocator.role("heading", { name: "This site can’t be found" })).toExist()
			yield* play.expect(Locator.text("ERR_NAME_NOT_RESOLVED")).toExist()
			yield* play.click(button("Try Again"))
			expect(shell.sent).toEqual([{ _tag: "ReloadTab", id: tab.id }])

			yield* show(state)
			yield* play.expect(alert).toBeAbsent()
			yield* play.expect(button("Try Again")).toBeAbsent()
		}),
	))

it("closes a named extension's side panel", () =>
	runPlay(
		Effect.gen(function* () {
			const { shell, play, show } = yield* mountChrome
			yield* show({
				...testBrowser,
				sidePanel: {
					extension: "reading-list",
					name: "Reading List",
					icon: "",
					frame: { x: 700, y: 40, width: 360, height: 600 },
				},
			})
			const panel = HtmlLocator.role("complementary", { name: "Reading List" })
			yield* play.expect(panel).toExist()
			yield* play.click(button("Close side panel"))
			expect(shell.sent).toEqual([{ _tag: "CloseSidePanel" }])
			yield* show(testBrowser)
			yield* play.expect(panel).toBeAbsent()
		}),
	))

it("opens the new-tab palette from the empty page and offers to recover a closed tab", () =>
	runPlay(
		Effect.gen(function* () {
			const { shell, play, show } = yield* mountChrome
			yield* show(testBrowser)
			const reopen = button("Reopen Closed Tab")
			yield* play.expect(Locator.text("No tabs open")).toExist()
			yield* play.expect(reopen).toBeAbsent()
			yield* play.click(Locator.inside(HtmlLocator.role("main"), button("Search or enter URL")))

			yield* show({ ...testBrowser, closedTabs: 1 })
			yield* play.click(reopen)
			expect(shell.sent).toEqual([
				{ _tag: "OpenPalette", mode: "NewTab" },
				{ _tag: "RunAction", id: "ReopenClosedTab" },
			])
			yield* show(sidebar(1))
			yield* play.expect(Locator.text("No tabs open")).toBeAbsent()
			yield* play.expect(reopen).toBeAbsent()
		}),
	))

it("keeps Stop available for tabs used by a disconnected agent", () =>
	runPlay(
		Effect.gen(function* () {
			const { shell, play, show } = yield* mountChrome
			const state = sidebar(1)
			const driving = [state.tabs[0]!.id]
			yield* show({ ...state, agent: { enabled: true, clients: 1, driving } })
			yield* play.expect(Locator.text("Agent connected · 1 tab")).toExist()

			yield* show({ ...state, agent: { enabled: true, clients: 0, driving } })
			yield* play.expect(Locator.text("Agent used 1 tab")).toExist()
			yield* play.click(button("Stop"))
			expect(shell.sent).toEqual([{ _tag: "StopAgents" }])
			yield* show(state)
			yield* play.expect(button("Stop")).toBeAbsent()
		}),
	))

it("shows manual update progress and offers a restart when a quiet update is ready", () =>
	runPlay(
		Effect.gen(function* () {
			const { shell, play, show } = yield* mountChrome
			const checking = { ...testBrowser.update, status: { _tag: "Checking" } } as const
			const progress = Locator.text("Checking for updates…")
			yield* show({ ...testBrowser, update: checking })
			yield* play.expect(progress).toBeAbsent()

			yield* show({ ...testBrowser, update: { ...checking, manual: true } })
			yield* play.expect(progress).toExist()
			yield* show({
				...testBrowser,
				update: { ...checking, status: { _tag: "Ready", version: "2.0.0" } },
			})
			yield* play.expect(progress).toBeAbsent()
			yield* play.expect(Locator.text("An update is ready!")).toExist()
			yield* play.click(button(/Restart to Update.*2\.0\.0/))
			expect(shell.sent).toEqual([{ _tag: "RunAction", id: "RestartToUpdate" }])
		}),
	))

it("says Bark was updated, opens its rows and goes when dismissed", () =>
	runPlay(
		Effect.gen(function* () {
			const { shell, play, show } = yield* mountChrome
			const title = Locator.text("Bark updated!")
			yield* show(testBrowser)
			yield* play.expect(title).toBeAbsent()

			const updated = {
				...testBrowser,
				updatedCard: { version: "2.0.0", rows: ["WhatsNew", "Star"] },
			} as const
			yield* show(updated)
			yield* play.expect(title).toExist()
			yield* play.click(button("What’s new"))
			yield* play.click(button("Star on GitHub"))
			yield* play.click(button("Dismiss"))
			expect(shell.sent).toEqual([
				{ _tag: "OpenUpdatedCardRow", row: "WhatsNew" },
				{ _tag: "OpenUpdatedCardRow", row: "Star" },
				{ _tag: "DismissUpdatedCard" },
			])

			// A downloaded update takes the card's place until Bark restarts into it.
			yield* show({
				...updated,
				update: { ...testBrowser.update, status: { _tag: "Ready", version: "2.1.0" } },
			})
			yield* play.expect(title).toBeAbsent()
			yield* play.expect(Locator.text("An update is ready!")).toExist()
		}),
	))

it("draws no window buttons in the unified bar where Windows draws its own, and one button for the menus", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, show } = yield* mountChrome
			yield* show({ ...testBrowser, addressBar: "Unified", windowButtons: "Windows" })
			yield* play.expect(button("Minimize")).toExist()
			yield* play.expect(button("File")).toExist()

			yield* show({ ...testBrowser, addressBar: "Unified", windowButtons: "Caption" })
			for (const name of ["Minimize", "Maximize", "Close", "File"])
				yield* play.expect(button(name)).toBeAbsent()
			yield* play.expect(button("Menu")).toExist()
		}),
	))

it("routes full-screen and Windows caption controls to the shell", () =>
	runPlay(
		Effect.gen(function* () {
			const { shell, play, show } = yield* mountChrome
			const minimize = button("Minimize")
			const exitFullScreen = button("Exit Full Screen")
			yield* show({ ...testBrowser, windowButtons: "FullScreen" })
			yield* play.expect(minimize).toHaveAttribute("disabled")
			yield* play.click(exitFullScreen)

			yield* show({ ...testBrowser, windowButtons: "Windows" })
			yield* play.expect(exitFullScreen).toBeAbsent()
			yield* play.click(minimize)
			yield* play.click(button("Maximize"))
			yield* play.click(button("Close"))
			expect(shell.sent).toEqual([
				{ _tag: "PressWindowButton", button: "Zoom" },
				{ _tag: "PressWindowButton", button: "Minimize" },
				{ _tag: "PressWindowButton", button: "Zoom" },
				{ _tag: "PressWindowButton", button: "Close" },
			])
		}),
	))

it("shows a manual update failure over the release card and restores the card when the check clears", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell, show } = yield* mountChrome
			const state: BrowserState = {
				...testBrowser,
				updatedCard: { version: "1.0.0", rows: ["WhatsNew"] },
			}
			const message = "Update download failed."
			const failed = { ...state.update, status: { _tag: "Failed", message } } as const
			const title = Locator.text("Bark updated!")
			yield* show({ ...state, update: failed })
			yield* play.expect(title).toExist()
			yield* play.expect(Locator.text(message)).toBeAbsent()
			yield* show({ ...state, update: { ...failed, manual: true } })
			yield* play.expect(Locator.text(message)).toExist()
			yield* play.expect(title).toBeAbsent()
			yield* show(state)
			yield* play.expect(Locator.text(message)).toBeAbsent()
			yield* play.expect(title).toExist()
			yield* play.click(button("Dismiss"))
			expect(shell.sent).toEqual([{ _tag: "DismissUpdatedCard" }])
		}),
	))

it("shows the icon and words an extension gave its button, and asks for its menu on a right click", () =>
	runPlay(
		Effect.gen(function* () {
			const { shell, play, show } = yield* mountChrome
			const reader = {
				id: "reader",
				name: "Dark Reader",
				version: "1",
				pinned: true,
				icon: "bark-icon://own",
			}
			const state = { ...sidebar(1), activeProfileId: testBrowser.activeProfileId }
			yield* show({ ...state, extensions: [reader] })
			const trigger = button("Dark Reader")
			yield* play.expect(trigger).toHaveAttribute("title", "Dark Reader")
			yield* show({
				...state,
				extensions: [{ ...reader, face: { icon: "bark-icon://off", title: "Off on this site" } }],
			})
			yield* play.expect(trigger).toHaveAttribute("title", "Off on this site")
			yield* play
				.expect(Locator.inside(trigger, HtmlLocator.role("presentation")))
				.toHaveAttribute("src", "bark-icon://off")
			yield* play.fire(trigger, "contextmenu", { x: 40, y: 12 })
			expect(shell.sent).toMatchObject([{ _tag: "ActivateExtension", id: "reader", menu: true }])
		}),
	))
