/**
 * The onboarding, pressed through as a person would: which steps a Mac gets, what each one asks the shell
 * for, and that the last one says the window can open.
 */
import {
	type ArcImport,
	type ArcItem,
	type ArcLibrary,
	type BrowserState,
	DEFAULT_PROFILE_ID,
	DEFAULT_THEME_ID,
	PRESET_THEMES,
	type ShellCommand,
} from "@bark/protocol"
import { Html } from "@effect/ui/html"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { Effect, Layer, Stream } from "effect"
import { describe, expect, it } from "vitest"
import { OnboardingNoDeps, WaitForStepExit } from "./Onboarding.ts"
import { SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"

const item = (id: string, title: string): ArcItem => ({
	id,
	url: `https://${id}.example`,
	title,
	favicon: null,
	folders: [],
})

const library: ArcLibrary = {
	favorites: [item("f1", "Mail")],
	spaces: [{ id: "work", title: "Work", icon: null, colors: [], pinned: [item("p1", "Docs")] }],
	cookies: { count: 40, sites: 7 },
	extensions: [{ id: "reader", name: "Dark Reader", icon: null, installed: false }],
}

const browser = (arcImport: ArcImport | null, defaultBrowser: boolean): BrowserState => ({
	profiles: [
		{
			id: DEFAULT_PROFILE_ID,
			name: "Personal",
			themeId: DEFAULT_THEME_ID,
			icon: { _tag: "Glyph", name: "home" },
			tabs: [],
			activeTabId: null,
			private: false,
		},
	],
	activeProfileId: DEFAULT_PROFILE_ID,
	tabs: [],
	activeTabId: null,
	extensions: [],
	extensionInstall: null,
	sidebarVisible: true,
	sidebarWidth: 260,
	addressBar: "TopBar",
	overlay: { _tag: "Intro", onboarding: true },
	site: null,
	prompt: null,
	signIn: null,
	arcImport,
	// No Chrome here unless a test says so: the step for it goes by.
	chromiumImport: { _tag: "Ready", profiles: [] },
	partition: "persist:test",
	themes: PRESET_THEMES,
	themeId: DEFAULT_THEME_ID,
	appearance: "Light",
	downloads: [],
	groups: [],
	liveFolders: [],
	archive: { after: "12Hours", tabs: [] },
	closedTabs: 0,
	folders: [],
	renamingFolder: null,
	renamingTab: null,
	splits: [],
	agent: { enabled: true, clients: 0, driving: [] },
	nowPlaying: [],
	peek: null,
	sidePanel: null,
	menu: null,
	littleArcs: [],
	defaultBrowser,
	defaultBrowserRoute: "Direct",
	usageSharing: true,
	usageAsked: true,
	update: { version: "1.0.0", status: { _tag: "Idle" }, manual: false },
	toast: null,
	windowButtons: "System",
	windowOpacity: 1,
	windowTranslucency: "Live",
	confirmQuit: true,
	searchEngine: { _tag: "Google" },
	appIcon: "Default",
})

const TestHtmlHost = Layer.succeed(
	Html.Host,
	Html.Host.of({
		focus: () => undefined,
		blur: () => undefined,
		scrollIntoView: () => undefined,
		measure: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 }),
		select: () => undefined,
		requestSubmit: () => false,
		showPicker: () => false,
	}),
)

/** A step that leaves at once, so the test does not wait out its exit. */
const InstantStepExit = WaitForStepExit.toLayer(
	Effect.succeed(() => Effect.succeed({ _tag: "CompletedWaitForStepExit" as const })),
)

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const usageSwitch = HtmlLocator.role("switch", { name: /^Share anonymous usage/ })
/** Whether the welcome's switch for sharing usage reads as on: it is the one switch the step has. */
const switchedOn = (root: { readonly query: (locator: Locator.Locator) => TestHost.TestNode | undefined }) =>
	root.query(Locator.attr("aria-checked", "true")) !== undefined

const mount = (rehearsing: boolean) => TestHost.mount(OnboardingNoDeps, { rehearsing })

/**
 * Mounts the onboarding on a shell that takes every command and keeps them, and hands `steps` a way to
 * tell it the browser's state, to press a button by its name, and what the shell was sent. `rehearsing`
 * mounts the one the intro draws under its cover, instead of the one that takes the steps.
 */
const onboarding = <A>(
	steps: (stage: {
		readonly root: Effect.Success<ReturnType<typeof mount>>
		readonly says: (state: BrowserState) => Effect.Effect<void, unknown, TestHost.TestHost>
		readonly press: (name: string | RegExp) => Effect.Effect<void, unknown, TestHost.TestHost>
		readonly sent: ReadonlyArray<ShellCommand>
	}) => Effect.Effect<A, unknown, TestHost.TestHost>,
	rehearsing = false,
) => {
	const sent: Array<ShellCommand> = []
	const TestShellBridge = Layer.succeed(
		ShellBridge,
		ShellBridge.of({
			states: Stream.never,
			histories: Stream.never,
			send: (command) => Effect.sync(() => void sent.push(command)),
			sendNow: () => undefined,
			activateExtension: () => Effect.void,
		}),
	)
	return Effect.gen(function* () {
		const root = yield* mount(rehearsing)
		yield* TestHost.settle
		return yield* steps({
			root,
			sent,
			says: (state) =>
				Effect.sync(() => root.send({ _tag: "ChangedBrowserState", state })).pipe(
					Effect.andThen(TestHost.settle),
				),
			press: (name) =>
				Effect.sync(() => Locator.fire(root.get(button(name)), "click")).pipe(
					Effect.andThen(TestHost.settle),
				),
		})
	}).pipe(
		Effect.scoped,
		Effect.provide(
			Layer.mergeAll(TestHost.layer(), TestHtmlHost, InstantStepExit, SendShellCommand.layer).pipe(
				Layer.provideMerge(TestShellBridge),
			),
		),
		Effect.runPromise,
	)
}

describe("Onboarding", () => {
	it("takes a Mac without Arc that already defaults to Bark from the welcome to a theme, and opens", () =>
		onboarding(({ root, says, press }) =>
			Effect.gen(function* () {
				yield* says(browser({ _tag: "NotFound" }, true))
				expect(root.text()).toContain("Welcome to Bark")
				yield* press("Get Started")
				expect(root.model()?.step).toBe("Theme")
				expect(root.emitted).toEqual([])
				// The last step's button opens the browser rather than going on.
				yield* press("Start Browsing")
				expect(root.emitted).toEqual([{ _tag: "Finished" }])
			}),
		))

	it("brings over what is still ticked of Arc", () =>
		onboarding(({ root, says, press, sent }) =>
			Effect.gen(function* () {
				yield* says(browser({ _tag: "Ready", library }, true))
				yield* press("Get Started")
				expect(root.model()?.step).toBe("Arc")
				yield* press(/^Sign-ins/)
				yield* press("Import 2 Tabs & 1 Extension")
				expect(sent).toEqual([
					{ _tag: "SetUsageSharing", enabled: true },
					{
						_tag: "ImportFromArc",
						selection: {
							favorites: true,
							spaceIds: ["work"],
							cookies: false,
							extensionIds: ["reader"],
						},
					},
				])
				// The shell takes it up, and the step lets go without waiting for it to finish.
				yield* says(browser({ _tag: "Importing", step: "Tabs", finished: 1, total: 2 }, true))
				yield* press("Continue")
				expect(root.model()?.step).toBe("Theme")
			}),
		))

	it("says what is shared, and sends the user's answer only as they go on from the welcome", () =>
		onboarding(({ root, says, press, sent }) =>
			Effect.gen(function* () {
				yield* says({
					...browser({ _tag: "NotFound" }, true),
					usageAsked: false,
					usageSharing: false,
				})
				expect(root.text()).toContain("Never the pages you visit")
				// Not asked yet, so the switch offers sharing.
				expect(switchedOn(root)).toBe(true)
				Locator.fire(root.get(usageSwitch), "click")
				yield* TestHost.settle
				expect(switchedOn(root)).toBe(false)
				expect(sent).toEqual([])
				yield* press("Get Started")
				expect(sent).toEqual([{ _tag: "SetUsageSharing", enabled: false }])
			}),
		))

	it("shows the choice made before when the welcome is shown again", () =>
		onboarding(({ root, says, press, sent }) =>
			Effect.gen(function* () {
				yield* says({ ...browser({ _tag: "NotFound" }, true), usageSharing: false })
				expect(switchedOn(root)).toBe(false)
				yield* press("Get Started")
				expect(sent).toEqual([{ _tag: "SetUsageSharing", enabled: false }])
			}),
		))

	it("opens the privacy policy from the welcome, and stays on it", () =>
		onboarding(({ root, says, press, sent }) =>
			Effect.gen(function* () {
				yield* says(browser({ _tag: "NotFound" }, true))
				yield* press("What Bark shares")
				expect(sent).toEqual([{ _tag: "ShowPrivacyPolicy" }])
				expect(root.model()?.step).toBe("Welcome")
			}),
		))

	it("brings the picked profile's bookmarks and history over from Chrome and its kind", () =>
		onboarding(({ root, says, press, sent }) =>
			Effect.gen(function* () {
				const withChrome = (chromiumImport: BrowserState["chromiumImport"]): BrowserState => ({
					...browser({ _tag: "NotFound" }, true),
					chromiumImport,
				})
				yield* says(
					withChrome({
						_tag: "Ready",
						profiles: [
							{
								id: "chrome",
								browser: "Chrome",
								name: "Person 1",
								bookmarks: 12,
								bookmarksProblem: null,
								history: true,
							},
							{
								id: "edge",
								browser: "Edge",
								name: "Profile 1",
								bookmarks: 3,
								bookmarksProblem: null,
								history: true,
							},
						],
					}),
				)
				yield* press("Get Started")
				expect(root.model()?.step).toBe("Chromium")
				// The profiles are a choice of one, as radio buttons.
				Locator.fire(root.get(HtmlLocator.role("radio", { name: /^Edge/ })), "click")
				yield* TestHost.settle
				yield* press(/^History/)
				yield* press("Import 3 Bookmarks")
				expect(sent).toEqual([
					{ _tag: "SetUsageSharing", enabled: true },
					{
						_tag: "ImportFromChromium",
						selection: { profileId: "edge", bookmarks: true, history: false },
					},
				])
				yield* says(withChrome({ _tag: "Importing", step: "Bookmarks" }))
				yield* press("Continue")
				expect(root.model()?.step).toBe("Theme")
			}),
		))

	it("goes past the Arc step by itself when Arc turns out not to be there", () =>
		onboarding(({ root, says, press }) =>
			Effect.gen(function* () {
				yield* says(browser({ _tag: "Scanning" }, true))
				yield* press("Get Started")
				expect(root.model()?.step).toBe("Arc")
				expect(root.text()).toContain("Looking through Arc")
				yield* says(browser({ _tag: "NotFound" }, true))
				expect(root.model()?.step).toBe("Theme")
			}),
		))

	it("asks the shell for the theme that is picked", () =>
		onboarding(({ says, press, sent }) =>
			Effect.gen(function* () {
				yield* says(browser({ _tag: "NotFound" }, true))
				yield* press("Get Started")
				yield* press("Midnight")
				expect(sent).toEqual([
					{ _tag: "SetUsageSharing", enabled: true },
					{ _tag: "SelectTheme", id: "midnight" },
				])
			}),
		))

	it("rehearses what every step draws, and takes none of them", () =>
		onboarding(
			({ root, says, sent }) =>
				Effect.gen(function* () {
					yield* says(browser({ _tag: "Scanning" }, false))
					// The Arc step with something to pick from, the import under way and the themes, all at once.
					expect(root.text()).toContain("Bring Arc with you")
					expect(root.text()).toContain("Moving you in…")
					expect(root.text()).toContain("Make it yours")
					expect(root.model()?.step).toBe("Welcome")
					expect(sent).toEqual([])
				}),
			true,
		))

	it("says on Windows that Settings is where Bark is chosen, and opens it there", () =>
		onboarding(({ root, says, press, sent }) =>
			Effect.gen(function* () {
				yield* says({ ...browser({ _tag: "NotFound" }, false), defaultBrowserRoute: "Settings" })
				yield* press("Get Started")
				yield* press("Continue")
				expect(root.text()).toContain("Windows asks you to choose it there")
				yield* press("Choose Bark in Settings")
				expect(sent).toEqual([
					{ _tag: "SetUsageSharing", enabled: true },
					{ _tag: "RunAction", id: "MakeDefaultBrowser" },
				])
			}),
		))

	it("asks to be the default browser, and opens once it is or is not to be", () =>
		onboarding(({ root, says, press, sent }) =>
			Effect.gen(function* () {
				yield* says(browser({ _tag: "NotFound" }, false))
				yield* press("Get Started")
				yield* press("Continue")
				expect(root.model()?.step).toBe("Default")
				yield* press("Make Bark the Default")
				expect(sent).toEqual([
					{ _tag: "SetUsageSharing", enabled: true },
					{ _tag: "RunAction", id: "MakeDefaultBrowser" },
				])
				expect(root.emitted).toEqual([])
				// macOS asked, and was told yes: the step says so, and is still a step.
				yield* says(browser({ _tag: "NotFound" }, true))
				expect(root.text()).toContain("Bark is your default browser")
				yield* press("Start Browsing")
				expect(root.emitted).toEqual([{ _tag: "Finished" }])
			}),
		))
})
