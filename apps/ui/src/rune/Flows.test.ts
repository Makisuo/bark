import { backdropOf, DEFAULT_THEME_ID } from "@bark/protocol"
import { expect, it } from "vitest"
import { Effect } from "effect"
import { runeFlow, waitForPatch } from "./flow.ts"

it("switches profiles from Settings and restores the active tab and theme of each", () =>
	runeFlow(
		({ browser, action, click, control, capture }) =>
			Effect.gen(function* () {
				const first = browser.state()
				action("NewProfile")
				yield* waitForPatch(() =>
					expect(browser.state().activeProfileId).not.toBe(first.activeProfileId),
				)
				const second = browser.state()
				expect(second.activeTabId).not.toBe(first.activeTabId)
				expect(second.themeId).not.toBe(first.themeId)
				action("ShowSettings")
				yield* click("Profiles")
				for (const expected of [first, second]) {
					yield* click("Switch")
					yield* waitForPatch(() =>
						expect(browser.state()).toMatchObject({
							activeProfileId: expected.activeProfileId,
							activeTabId: expected.activeTabId,
							themeId: expected.themeId,
						}),
					)
					const profile = expected.profiles.find((p) => p.id === expected.activeProfileId)!
					yield* control("Profiles, current profile " + profile.name)
					capture(expected === first ? "original-profile" : "new-profile")
				}
			}),
		{ pins: 2 },
	))

it("switches presets, edits a custom theme and restores its colors after switching back", () =>
	runeFlow(({ browser, action, click, fill, control, shell, overlay, capture }) =>
		Effect.gen(function* () {
			const theme = () => browser.state().themes.find((t) => t.id === browser.state().themeId)!
			action("EditTheme")
			yield* click("Graphite")
			yield* waitForPatch(() => expect(theme().name).toBe("Graphite"))
			const preset = theme()
			yield* click("Dark")
			yield* waitForPatch(() => expect(theme().origin).toBe("Custom"))
			const custom = theme()
			yield* waitForPatch(() =>
				expect([...shell.nodes.values()].some((n) => n.attrs.scheme === "dark")).toBe(true),
			)
			yield* fill("Intensity", "37")
			yield* waitForPatch(() => expect(backdropOf(theme(), "Light").intensity).toBeCloseTo(0.37))
			expect(theme().id).toBe(custom.id)
			const edited = backdropOf(theme(), "Light")
			expect(browser.state().themes.find((t) => t.id === preset.id)).toEqual(preset)
			yield* click("Bark")
			yield* waitForPatch(() => expect(browser.state().themeId).toBe(DEFAULT_THEME_ID))
			yield* control("Edit Theme: Bark")
			yield* click("More themes")
			yield* click(custom.name)
			yield* waitForPatch(() => expect(theme().id).toBe(custom.id))
			expect(backdropOf(theme(), "Light")).toEqual(edited)
			expect(edited.scheme).toBe("Dark")
			yield* control("Edit Theme: " + custom.name)
			const dark = yield* control("Dark")
			expect(overlay.nodes.get(dark)?.attrs.class?.split(" ")).toContain("selected")
			capture("custom-theme")
			yield* click("Delete " + custom.name)
			yield* waitForPatch(() => expect(browser.state().themeId).toBe(DEFAULT_THEME_ID))
			expect(browser.state().themes.some((t) => t.id === custom.id)).toBe(false)
			yield* control("Edit Theme: Bark")
		}),
	))

it("changes theme modes without duplicating a custom theme", () =>
	runeFlow(({ browser, action, click, shell, capture }) =>
		Effect.gen(function* () {
			action("EditTheme")
			const count = browser.state().themes.length
			for (const mode of ["Dark", "Light", "Auto"] as const) {
				yield* click(mode === "Auto" ? "Auto: follow the system" : mode)
				yield* waitForPatch(() => {
					const state = browser.state()
					const theme = state.themes.find((t) => t.id === state.themeId)!
					expect(state.themes).toHaveLength(count + 1)
					expect(theme.origin).toBe("Custom")
					expect(theme.look).toMatchObject(
						mode === "Auto"
							? { _tag: "Adaptive" }
							: { _tag: "Fixed", backdrop: { scheme: mode } },
					)
					const scheme = mode === "Auto" ? state.appearance : mode
					expect([...shell.nodes.values()].find((n) => n.attrs.scheme)?.attrs.scheme).toBe(
						scheme.toLowerCase(),
					)
				})
				capture("theme-" + mode.toLowerCase())
			}
		}),
	))

// The same flow with one engine, and with Chromium's pages beside WebKit's as the Rune host runs them.
it.each(["Memory", "Hybrid"] as const)(
	"opens a URL from the palette and returns to the previous tab through the sidebar (%s)",
	(engines) =>
		runeFlow(
			({ browser, action, fill, press, clickShell }) =>
				Effect.gen(function* () {
					const first = browser.state().activeTabId
					expect(first).not.toBeNull()
					action("NewTab")
					yield* fill("Search or enter URL", "https://example.net/hello")
					yield* press("https://example.net/hello", "Enter")
					yield* waitForPatch(() => {
						const state = browser.state()
						expect(state.tabs.find((t) => t.id === state.activeTabId)?.url).toBe(
							"https://example.net/hello",
						)
						expect(state.overlay).toBeNull()
					})
					yield* clickShell("example.org")
					yield* waitForPatch(() => expect(browser.state().activeTabId).toBe(first))
				}),
			{ pins: 1, ...(engines === "Hybrid" && { engines: ["Chromium", "WebKit"] as const }) },
		),
)

it("draws a site dark from the site controls and keeps it for the site, from Auto to On, Off and Auto again", () =>
	runeFlow(
		({ browser, click, overlay, capture }) =>
			Effect.gen(function* () {
				/** The Dark Mode row's label, which says what the site is set to and whether it is drawn dark. */
				const darkRow = (state: "On" | "Off" | "Auto (on)" | "Auto (off)") =>
					waitForPatch(() => {
						const labels = [...overlay.nodes.values()].map((node) => node.attrs.label ?? "")
						const label = labels.find(
							(each) => each.startsWith("Dark Mode") && each.endsWith(state),
						)
						if (label === undefined)
							throw new Error(
								"No Dark Mode row that is " + state + " among " + labels.join(" | "),
							)
						return label
					})
				const open = (url: string) =>
					Effect.gen(function* () {
						browser.openTab(url, true, "Today")
						browser.run({
							_tag: "OpenSiteControls",
							anchor: { x: 120, y: 20, width: 28, height: 28 },
						})
						yield* waitForPatch(() => expect(browser.state().overlay?._tag).toBe("SiteControls"))
					})
				yield* open("https://reader.example/")
				// Set to nothing: Auto, which is light in Light appearance.
				const auto = yield* darkRow("Auto (off)")
				capture("dark-mode-1-auto")
				yield* click(auto)
				yield* waitForPatch(() => expect(browser.state().site?.darkMode).toBe(true))
				yield* darkRow("On")
				capture("dark-mode-2-on")
				browser.run({ _tag: "CloseOverlay" })
				yield* open("https://other.example/")
				yield* waitForPatch(() => expect(browser.state().site?.darkMode).toBe(false))
				yield* darkRow("Auto (off)")
				capture("dark-mode-3-other-site")
				browser.run({ _tag: "CloseOverlay" })
				yield* open("https://reader.example/later")
				yield* waitForPatch(() => expect(browser.state().site?.darkMode).toBe(true))
				// Then Off, which stays light in Dark appearance too, and back to Auto.
				yield* click(yield* darkRow("On"))
				yield* waitForPatch(() => expect(browser.state().site?.darkModeSetting).toBe("Light"))
				const off = yield* darkRow("Off")
				capture("dark-mode-4-off")
				yield* click(off)
				yield* waitForPatch(() => expect(browser.state().site?.darkModeSetting).toBe("Auto"))
				yield* darkRow("Auto (off)")
			}),
		{ features: ["AutoDarkMode"] },
	))

it("turns off darkening sites in Dark appearance from Settings, and on again", () =>
	runeFlow(
		({ browser, action, click, overlay, capture }) =>
			Effect.gen(function* () {
				const label = "Darken sites in Dark appearance"
				/** Waits until the switch is drawn `on`: its knob at the end (`settings-switch` in `Settings.ts`). */
				const drawn = (on: boolean) =>
					waitForPatch(() =>
						expect(
							[...overlay.nodes.values()].some(
								(node) => node.attrs.label === label && (node.attrs.justify === "end") === on,
							),
						).toBe(true),
					)
				action("ShowSettings")
				yield* click("Appearance")
				yield* drawn(true)
				expect(browser.state().darkenInDarkAppearance).toBe(true)
				capture("dark-appearance-1-on")
				yield* click(label)
				yield* waitForPatch(() => expect(browser.state().darkenInDarkAppearance).toBe(false))
				yield* drawn(false)
				capture("dark-appearance-2-off")
				yield* click(label)
				yield* waitForPatch(() => expect(browser.state().darkenInDarkAppearance).toBe(true))
				yield* drawn(true)
			}),
		{ features: ["AutoDarkMode"] },
	))

it("counts what a Chromium page blocked in Site Controls, pauses blocking there, and shows it in Privacy", () =>
	runeFlow(
		({ browser, chromium, action, click, control, overlay, capture }) =>
			Effect.gen(function* () {
				const id = browser.openTab("https://news.example/story", true, "Today")
				yield* waitForPatch(() =>
					expect(browser.contentsOf(id)?.url()).toBe("https://news.example/story"),
				)
				const page = browser.contentsOf(id)!
				browser.run({ _tag: "OpenSiteControls", anchor: { x: 650, y: 20, width: 28, height: 28 } })
				for (const path of ["ads.js", "pixel.gif", "beacon"])
					chromium.emit({ _tag: "Blocked", id: page.id, url: `https://ad.doubleclick.net/${path}` })
				yield* waitForPatch(() => expect(browser.state().site?.blocking?.blocked).toBe(3))
				const shows = (text: string) =>
					waitForPatch(() =>
						expect([...overlay.nodes.values()].map((node) => node.text)).toContain(text),
					)
				yield* shows("3 blocked")
				capture("site-blocking-counted")
				yield* click("Block trackers on this site")
				yield* shows("Paused on this site")
				capture("site-blocking-paused")
				yield* click("Block trackers on this site")
				// On again: the page's count shows where "Paused" was.
				yield* waitForPatch(() =>
					expect(
						[...overlay.nodes.values()].some((node) => /^\d+ blocked$/.test(node.text ?? "")),
					).toBe(true),
				)
				action("ShowSettings")
				yield* click("Privacy")
				yield* control("Block ads and trackers")
				capture("settings-blocking")
			}),
		{ engines: ["Chromium"] },
	))
