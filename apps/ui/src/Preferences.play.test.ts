import {
	type BrowserState,
	DEFAULT_PROFILE_ID,
	PRESET_THEMES,
	ProfileId,
	type Profile,
	type Theme,
	ThemeId,
	ThemeLook,
} from "@bark/protocol"
import { HtmlLocator, TestGlobalEvents } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { mountOverlay as mount, runPlay as run } from "./test-play.ts"
import { ICON_PICKER_EXIT_MS, PALETTE_EXIT_MS, THEME_EDITOR_EXIT_MS } from "./overlay-exit.ts"
import { testBrowser } from "./test-shell.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

const button = (name: string) => HtmlLocator.role("button", { name })
const field = (label: string) => Locator.attr("aria-label", label)
const tags = (sent: ReadonlyArray<{ readonly _tag: string }>) => sent.map((command) => command._tag)

const work: Profile = {
	id: ProfileId.make("work"),
	name: "Work",
	themeId: PRESET_THEMES[1]!.id,
	icon: { _tag: "Glyph", name: "briefcase" },
	tabs: [],
	activeTabId: null,
	private: false,
	pinnedCollapsed: false,
}

const twoProfiles: BrowserState = { ...testBrowser, profiles: [...testBrowser.profiles, work] }

const settingsOn = (
	section: "Profiles" | "Appearance" | "General" | "Privacy",
	state = twoProfiles,
): BrowserState => ({
	...state,
	overlay: { _tag: "Settings", section },
})

const custom: Theme = {
	id: ThemeId.make("custom-1"),
	name: "Sunset",
	origin: "Custom",
	look: ThemeLook.cases.Fixed.make({
		backdrop: { colors: ["#cc5533"], intensity: 0.5, grain: 0, scheme: "Light" },
	}),
}

it("renames a profile with Enter, puts a draft back on Escape and closes on a second Escape", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(settingsOn("Profiles"))
			const name = field("Name of Work")
			yield* play.type(name, "Studio")
			yield* play.keydown(name, "Enter")
			expect(shell.sent).toEqual([{ _tag: "RenameProfile", id: work.id, name: "Studio" }])

			// The shell renames it, so the field is labelled by its new name.
			const renamed = settingsOn("Profiles", {
				...twoProfiles,
				profiles: [testBrowser.profiles[0]!, { ...work, name: "Studio" }],
			})
			yield* shell.state(renamed)
			const studio = field("Name of Studio")
			yield* play.type(studio, "Half typed")
			yield* play.keydown("document", "Escape")
			yield* play.expect(studio).toHaveValue("Studio")
			yield* play.expect(HtmlLocator.role("dialog", { name: "Settings" })).toExist()
			expect(shell.sent).toHaveLength(1)

			yield* play.keydown("document", "Escape")
			expect(tags(shell.sent)).toEqual(["RenameProfile", "CloseOverlay"])
		}),
	))

it("saves a draft when typing moves to another profile and when the sheet closes mid-edit", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(settingsOn("Profiles"))
			yield* play.type(field("Name of Work"), "Office")
			yield* play.type(field("Name of Personal"), "Home")
			expect(shell.sent).toEqual([{ _tag: "RenameProfile", id: work.id, name: "Office" }])

			// The shell closes the sheet (a press on the sidebar, a shortcut) while "Home" is still typed.
			yield* shell.state(twoProfiles)
			yield* TestHost.settle
			expect(shell.sent[1]).toEqual({ _tag: "RenameProfile", id: DEFAULT_PROFILE_ID, name: "Home" })
			yield* play.expect(HtmlLocator.role("dialog", { name: "Settings" })).toHaveAttribute("inert")
			expect(tags(shell.sent)).not.toContain("FinishedOverlayExit")
			yield* TestClock.adjust(PALETTE_EXIT_MS)
			expect(tags(shell.sent)).toEqual(["RenameProfile", "RenameProfile", "FinishedOverlayExit"])
		}),
	))

it("saves a typed profile name on blur only once", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(settingsOn("Profiles"))
			const name = field("Name of Work")
			yield* play.type(name, "Clients")
			yield* play.blur(name)
			yield* play.blur(name)
			expect(shell.sent).toEqual([{ _tag: "RenameProfile", id: work.id, name: "Clients" }])
		}),
	))

it("switches to another profile and opens its menu, but offers no switch for the active one", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(settingsOn("Profiles"))
			yield* play.expect(button("Switch")).toHaveCount(1)
			yield* play.click(button("Switch"))
			expect(shell.sent).toEqual([{ _tag: "SelectProfile", id: work.id }])
			yield* play.click(button("More for Work"))
			expect(shell.sent[1]).toMatchObject({ _tag: "ShowProfileMenu", id: work.id })
		}),
	))

it("steps through the sections with the arrow keys, round from the first to the last", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(settingsOn("General"))
			const tab = (name: string) => HtmlLocator.role("tab", { name })
			yield* play.expect(tab("General")).toHaveAttribute("aria-selected", "true")
			yield* play.keydown(tab("General"), "ArrowUp")
			yield* play.expect(tab("About")).toHaveAttribute("aria-selected", "true")
			yield* play.expect(tab("About")).toHaveAttribute("tabindex", "0")
			yield* play.expect(tab("General")).toHaveAttribute("tabindex", "-1")
			yield* play.keydown(tab("About"), "ArrowDown")
			yield* play.keydown(tab("General"), "ArrowDown")
			yield* play.expect(tab("Appearance")).toHaveAttribute("aria-selected", "true")
			yield* play.expect(HtmlLocator.role("radiogroup", { name: "Mode" })).toExist()
			yield* play.click(tab("Profiles"))
			yield* play.expect(button("New profile")).toExist()
			expect(shell.sent).toEqual([])
		}),
	))

it("sets the theme mode by click and arrow key, picks a theme and deletes only a custom one", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const state = settingsOn("Appearance", { ...twoProfiles, themes: [...PRESET_THEMES, custom] })
			yield* shell.state(state)
			yield* play.click(HtmlLocator.role("radio", { name: "Dark" }))
			// The arrow keys move from the mode the theme has, Auto for Bark's adaptive default.
			yield* play.keydown(HtmlLocator.role("radio", { name: "Auto" }), "ArrowLeft")
			expect(shell.sent).toEqual([
				{ _tag: "SetThemeMode", mode: "Dark" },
				{ _tag: "SetThemeMode", mode: "Dark" },
			])
			yield* play.click(button("Graphite"))
			expect(shell.sent[2]).toEqual({ _tag: "SelectTheme", id: PRESET_THEMES[1]!.id })
			yield* play.expect(button("Delete Graphite")).toBeAbsent()
			yield* play.click(button("Delete Sunset"))
			expect(shell.sent[3]).toEqual({ _tag: "DeleteTheme", id: custom.id })
		}),
	))

it("hides the theme list for a private profile", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const secret: Profile = { ...work, id: ProfileId.make("private"), name: "Private", private: true }
			yield* shell.state(
				settingsOn("Appearance", {
					...testBrowser,
					profiles: [...testBrowser.profiles, secret],
					activeProfileId: secret.id,
				}),
			)
			yield* play.expect(Locator.text("Private browsing always uses its own dark theme.")).toExist()
			yield* play.expect(HtmlLocator.role("list", { name: "Themes" })).toBeAbsent()
		}),
	))

it("picks profile icons without closing, saves the name on Enter and drops it on Escape", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const anchor = { x: 10, y: 10, width: 24, height: 24 }
			const editing: BrowserState = {
				...testBrowser,
				overlay: { _tag: "EditProfile", id: DEFAULT_PROFILE_ID, anchor },
			}
			yield* shell.state(editing)
			const dialog = HtmlLocator.role("dialog", { name: "Edit Personal" })
			yield* play.expect(button("home")).toHaveAttribute("aria-pressed", "true")
			yield* play.click(button("briefcase"))
			expect(shell.sent).toEqual([
				{
					_tag: "SetProfileIcon",
					id: DEFAULT_PROFILE_ID,
					icon: { _tag: "Glyph", name: "briefcase" },
				},
			])
			yield* play.expect(dialog).toExist()

			const name = field("Profile Name")
			yield* play.type(name, "Home")
			yield* play.keydown(name, "Enter")
			expect(shell.sent[1]).toEqual({ _tag: "RenameProfile", id: DEFAULT_PROFILE_ID, name: "Home" })
			yield* play.type(name, "Never mind")
			yield* play.keydown("document", "Escape")
			expect(tags(shell.sent)).toEqual(["SetProfileIcon", "RenameProfile", "CloseOverlay"])

			yield* shell.state(testBrowser)
			yield* play.expect(dialog).toExist()
			yield* TestClock.adjust(ICON_PICKER_EXIT_MS)
			yield* play.expect(dialog).toBeAbsent()
			expect(tags(shell.sent).at(-1)).toBe("FinishedOverlayExit")
		}),
	))

it("saves a typed profile name when pressing outside the editor", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const anchor = { x: 10, y: 10, width: 24, height: 24 }
			yield* shell.state({
				...testBrowser,
				overlay: { _tag: "EditProfile", id: DEFAULT_PROFILE_ID, anchor },
			})
			yield* play.type(field("Profile Name"), "Weekend")
			yield* play.click(Locator.attr("class", "site-backdrop"))
			expect(shell.sent).toEqual([
				{ _tag: "CloseOverlay" },
				{ _tag: "RenameProfile", id: DEFAULT_PROFILE_ID, name: "Weekend" },
			])
		}),
	))

it("edits colours within bounds, pages the themes and closes the theme editor after its exit", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const editing: BrowserState = {
				...testBrowser,
				themes: [...PRESET_THEMES, custom],
				themeId: custom.id,
				overlay: { _tag: "ThemeEditor" },
			}
			yield* shell.state(editing)
			const dialog = HtmlLocator.role("dialog", { name: "Edit Theme: Sunset" })
			yield* play.expect(dialog).toExist()
			yield* play.expect(button("Remove a color")).toHaveAttribute("disabled")
			yield* play.click(button("Add a color"))
			expect(shell.sent[0]).toMatchObject({ _tag: "EditTheme", backdrop: { intensity: 0.5 } })
			expect(shell.sent[0]).toHaveProperty("backdrop.colors.length", 2)

			// Ten presets, the custom theme and the import make two pages of eight; Sunset is on the second.
			yield* play.expect(button("More themes")).toHaveAttribute("disabled")
			yield* play.click(button("Import from Arc"))
			expect(shell.sent[1]).toEqual({ _tag: "RunAction", id: "ImportArcThemes" })
			yield* play.click(button("Previous themes"))
			yield* play.expect(button("Previous themes")).toHaveAttribute("disabled")
			yield* play.expect(button("Import from Arc")).toBeAbsent()
			yield* play.click(button("Graphite"))
			expect(shell.sent[2]).toEqual({ _tag: "SelectTheme", id: PRESET_THEMES[1]!.id })

			yield* play.keydown("document", "Escape")
			expect(tags(shell.sent).at(-1)).toBe("CloseOverlay")
			yield* shell.state({ ...editing, overlay: null })
			yield* play.expect(dialog).toHaveAttribute("inert")
			yield* TestClock.adjust(THEME_EDITOR_EXIT_MS)
			yield* play.expect(dialog).toBeAbsent()
			expect(tags(shell.sent).at(-1)).toBe("FinishedOverlayExit")
		}),
	))

it("creates a profile from Settings, then renames it and switches back in the running browser", () =>
	withBrowserPlay(({ play }, browser) =>
		Effect.gen(function* () {
			const personal = browser.state().activeProfileId
			browser.runUserAction("ShowSettings", "Ui")
			yield* publish
			yield* play.click(HtmlLocator.role("tab", { name: "Profiles" }))
			yield* play.click(button("New profile"))
			yield* publishUntil("the new profile", () => browser.state().profiles.length === 2)
			// A new profile starts on screen with the palette open, which takes the place of Settings.
			const created = browser.state().profiles.find((each) => each.id !== personal)
			expect(created).toBeDefined()
			expect(browser.state()).toMatchObject({
				activeProfileId: created?.id,
				overlay: { _tag: "Palette" },
			})

			browser.runUserAction("ShowSettings", "Ui")
			yield* publish
			yield* TestClock.adjust(PALETTE_EXIT_MS)
			yield* play
				.expect(HtmlLocator.role("tab", { name: "Profiles" }))
				.toHaveAttribute("aria-selected", "true")
			const name = field(`Name of ${created?.name}`)
			yield* play.type(name, "Research")
			yield* play.keydown(name, "Enter")
			yield* publish
			expect(browser.state().profiles.find((each) => each.id === created?.id)?.name).toBe("Research")
			yield* play.expect(field("Name of Research")).toExist()

			yield* play.click(button("Switch"))
			yield* publish
			expect(browser.state().activeProfileId).toBe(personal)
			expect(browser.state().overlay).toMatchObject({ _tag: "Settings" })
		}),
	))

it("gives the active profile the theme picked in Settings", () =>
	withBrowserPlay(({ play }, browser) =>
		Effect.gen(function* () {
			browser.runUserAction("ShowSettings", "Ui")
			yield* publish
			yield* play.click(HtmlLocator.role("tab", { name: "Appearance" }))
			const graphite = button("Graphite")
			yield* play.click(graphite)
			yield* publish
			yield* play.expect(graphite).toHaveAttribute("aria-pressed", "true")
			const state = browser.state()
			expect(state.themeId).toBe(PRESET_THEMES[1]!.id)
			expect(state.profiles.find((each) => each.id === state.activeProfileId)?.themeId).toBe(
				state.themeId,
			)
		}),
	))

it("updates grain from the native dial and gives alignment feedback at the end of the range", () =>
	run(
		Effect.gen(function* () {
			const { shell, play } = yield* mount
			yield* shell.state({ ...testBrowser, overlay: { _tag: "ThemeEditor" } })
			yield* play.expect(button("Dark")).toExist()
			for (const value of [40, 100]) {
				yield* TestGlobalEvents.fireCustomEvent("bark:theme", {
					detail: { kind: "input", x: 0, y: 0, value },
				})
				yield* TestHost.settle
			}
			expect(shell.sent).toMatchObject([
				{ _tag: "EditTheme", backdrop: { grain: 0.4 } },
				{ _tag: "PlayHaptic", pattern: "LevelChange" },
				{ _tag: "EditTheme", backdrop: { grain: 1 } },
				{ _tag: "PlayHaptic", pattern: "Alignment" },
			])
		}),
	))

it("moves a colour handle only between a pad press and release", () =>
	run(
		Effect.gen(function* () {
			const { shell, play } = yield* mount
			yield* shell.state({ ...testBrowser, overlay: { _tag: "ThemeEditor" } })
			yield* play.expect(button("Dark")).toExist()
			const pad = (kind: string, x: number) =>
				TestGlobalEvents.fireCustomEvent("bark:theme", {
					detail: { kind, x, y: 0.3, value: 0 },
				}).pipe(Effect.andThen(TestHost.settle))
			yield* pad("padMove", 0.1)
			expect(shell.sent).toEqual([])
			yield* pad("padStart", 0.2)
			yield* pad("padMove", 0.7)
			yield* pad("padEnd", 0.7)
			yield* pad("padMove", 0.9)
			expect(tags(shell.sent)).toEqual(["EditTheme", "EditTheme"])
			const edits = shell.sent.filter((command) => command._tag === "EditTheme")
			expect(edits[0]?.backdrop.colors).not.toEqual(edits[1]?.backdrop.colors)
		}),
	))

it("validates the custom search template before accepting Enter and reflects the saved engine", () =>
	run(
		Effect.gen(function* () {
			const { shell, play } = yield* mount
			yield* shell.state(settingsOn("General"))
			yield* play.fire(field("Search engine"), "change", { value: "Custom" })
			const address = field("Custom search address")
			yield* play.type(address, "https://search.example/")
			yield* play.expect(button("Save")).toHaveAttribute("disabled")
			yield* play.keydown(address, "Enter")
			expect(shell.sent).toEqual([])
			const template = "https://search.example/?q=%s"
			yield* play.type(address, template)
			yield* play.keydown(address, "Enter")
			const engine = { _tag: "Custom", template } as const
			expect(shell.sent).toEqual([{ _tag: "SetSearchEngine", engine }])
			yield* shell.state(settingsOn("General", { ...twoProfiles, searchEngine: engine }))
			yield* play.expect(button("Saved")).toHaveAttribute("disabled")
			yield* play.expect(address).toHaveValue(template)
		}),
	))

it("keeps the selected privacy options after Escape and only clears them on confirmation", () =>
	run(
		Effect.gen(function* () {
			const { shell, play } = yield* mount
			yield* shell.state(settingsOn("Privacy"))
			yield* play.click(HtmlLocator.role("radio", { name: "All Time" }))
			const cookies = HtmlLocator.role("switch", { name: "Cookies and site data" })
			yield* play.click(cookies)
			yield* play.click(button("Clear browsing data…"))
			yield* play.keydown("document", "Escape")
			yield* play.expect(cookies).toHaveAttribute("aria-checked", "false")
			expect(shell.sent).toEqual([])
			yield* play.click(button("Clear browsing data…"))
			yield* play.click(button("Clear"))
			expect(shell.sent).toEqual([
				{
					_tag: "ClearBrowsingData",
					data: { range: "AllTime", history: true, cookies: false, cache: true, downloads: false },
				},
			])
			yield* play.expect(Locator.text("Cleared")).toExist()
		}),
	))

it("applies window opacity as a fraction and disables the slider when unsupported", () =>
	run(
		Effect.gen(function* () {
			const { shell, play } = yield* mount
			const opacity = field("Window opacity")
			yield* shell.state(settingsOn("Appearance"))
			yield* play.fire(opacity, "input", { value: "85" })
			expect(shell.sent).toEqual([{ _tag: "SetWindowOpacity", opacity: 0.85 }])
			yield* shell.state(settingsOn("Appearance", { ...twoProfiles, windowOpacity: 0.85 }))
			yield* play.expect(opacity).toHaveAttribute("aria-valuetext", "85%")
			yield* shell.state(
				settingsOn("Appearance", { ...twoProfiles, windowTranslucency: "Unsupported" }),
			)
			yield* play.expect(opacity).toHaveAttribute("disabled")
		}),
	))
