import { expect, it } from "vitest"
import { Effect } from "effect"
import { runeFlow, waitForPatch } from "./flow.ts"

it("shows the tab switcher's recent tabs while ⌃ is held and goes to the card picked", () =>
	runeFlow(({ browser, memory, overlay, capture }) =>
		Effect.gen(function* () {
			const hosts = ["github.com", "linear.app", "figma.com", "news.ycombinator.com"]
			const ids = hosts.map((host) => browser.openTab(`https://${host}/`, true, "Today"))
			yield* waitForPatch(() =>
				expect(browser.state().tabs.length).toBeGreaterThanOrEqual(hosts.length),
			)
			const win = memory.commands.find((c) => c.op === "window")!
			const press = (key: string) => memory.emit({ _tag: "Shortcut", id: win.id, key })
			press("⌃⇥")
			const selected = (host: string) =>
				waitForPatch(() =>
					expect(
						[...overlay.nodes.values()].find(
							(n) => n.attrs.label === host && n.attrs.role === "option",
						)?.attrs.aria,
					).toBe("selected"),
				)
			yield* selected("figma.com")
			capture("tab-switcher")
			press("⌃⇥")
			yield* selected("linear.app")
			capture("tab-switcher-held")
			memory.emit({ _tag: "ControlReleased", id: win.id })
			yield* waitForPatch(() => expect(browser.activeTabId()).toBe(ids[1]))
			yield* waitForPatch(() => expect(browser.state().overlay).toBeNull())
			capture("tab-switcher-done")
		}),
	))

it("rebinds Find from Settings ▸ Shortcuts and finds it by the keys spelled out", () =>
	runeFlow(({ browser, memory, overlay, action, click, fill, capture }) =>
		Effect.gen(function* () {
			browser.openTab("https://docs.google.com/", true, "Today")
			action("ShowSettings")
			yield* click("Shortcuts")
			yield* waitForPatch(() => expect(browser.state().overlay?._tag).toBe("Settings"))
			capture("settings-shortcuts")
			// What the overlay draws, which can trail the browser's state by a publish.
			const labelled = (label: string) =>
				[...overlay.nodes.values()].some((n) => n.attrs.label === label)
			const shows = (text: string) => [...overlay.nodes.values()].some((n) => n.text === text)
			yield* fill("Search shortcuts", "command f")
			yield* waitForPatch(() => {
				expect(labelled("Find shortcut")).toBe(true)
				expect(labelled("Find Next shortcut")).toBe(false)
			})
			capture("shortcut-search")
			yield* click("Find shortcut")
			yield* waitForPatch(() => expect(shows("Type Shortcut…")).toBe(true))
			capture("shortcut-recording")
			const win = memory.commands.find((c) => c.op === "window")!
			memory.emit({ _tag: "Keys", id: win.id, key: "⌘E" })
			yield* waitForPatch(() => expect(browser.state().keyBindings.keys).toEqual({ FindInPage: "⌘E" }))
			// Once the overlay has the new keys, the old ones no longer find it.
			yield* waitForPatch(() => {
				expect(shows("Type Shortcut…")).toBe(false)
				expect(shows("No shortcuts match.")).toBe(true)
			})
			yield* fill("Search shortcuts", "command e")
			yield* waitForPatch(() => {
				expect(shows("No shortcuts match.")).toBe(false)
				expect(labelled("Find shortcut")).toBe(true)
			})
			capture("shortcut-rebound")
		}),
	))

it("says to press a Use Both shortcut again when the page kept it", () =>
	runeFlow(({ browser, memory, capture }) =>
		Effect.gen(function* () {
			browser.openTab("https://docs.google.com/", true, "Today")
			browser.run({ _tag: "SetShortcutPriority", id: "CloseTab", priority: "UseBoth" })
			const win = memory.commands.find((c) => c.op === "window")!
			memory.emit({ _tag: "ShortcutToPage", id: win.id, key: "⌘W" })
			yield* waitForPatch(() =>
				expect(browser.state().toast).toMatchObject({ kind: "PressAgain", keys: "⌘W" }),
			)
			capture("press-again")
		}),
	))
