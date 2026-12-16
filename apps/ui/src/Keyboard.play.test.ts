import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { publish, withBrowserPlay } from "./test-browser-play.ts"

const button = (name: string) => HtmlLocator.role("button", { name })
const card = (name: string) => HtmlLocator.role("option", { name })
const field = (name: string) => Locator.attr("aria-label", name)
const switcher = HtmlLocator.role("listbox", { name: "Recent Tabs" })

interface ShortcutLists {
	readonly op: string
	readonly role?: string
	readonly shortcuts: ReadonlyArray<string>
	readonly pageFirst: ReadonlyArray<string>
	readonly useBoth: ReadonlyArray<string>
}

/** The keys Bark last told the main window are its, as it opened or since, and which the page has first. */
const lastShortcuts = (commands: ReadonlyArray<{ readonly op: string }>) =>
	commands.findLast(
		(c): c is ShortcutLists =>
			c.op === "shortcuts" || (c.op === "window" && "role" in c && c.role === "main"),
	)

it("switches to the most recent tab with a tap of ⌃⇥ and goes further back while ⌃ is held", () =>
	withBrowserPlay(({ play, memory }, browser) =>
		Effect.gen(function* () {
			const first = browser.openTab("https://first.example/", true, "Today")
			yield* publish
			const second = browser.openTab("https://second.example/", true, "Today")
			yield* publish
			const third = browser.openTab("https://third.example/", true, "Today")
			yield* publish
			const win = memory.commands.find((c) => c.op === "window")!
			const press = (key: string) => memory.emit({ _tag: "Shortcut", id: win.id, key })
			const release = () => memory.emit({ _tag: "ControlReleased", id: win.id })

			// ⌃` is the page's until the switcher opens: it does nothing of Bark's on its own.
			expect(lastShortcuts(memory.commands)!.shortcuts).not.toContain("⌃`")
			press("⌃`")
			yield* publish
			expect(browser.activeTabId()).toBe(third)

			// A tap goes back to the tab used before, with no panel.
			press("⌃⇥")
			yield* publish
			release()
			yield* publish
			expect(browser.activeTabId()).toBe(second)
			yield* play.expect(switcher).toBeAbsent()

			// Held, the panel shows the tabs by when each was last used, and ⌃⇥ again reaches the oldest.
			press("⌃⇥")
			press("⌃⇥")
			yield* TestClock.adjust(200)
			yield* publish
			yield* play.expect(switcher).toExist()
			expect(lastShortcuts(memory.commands)!.shortcuts).toContain("⌃`")
			yield* play.expect(card("second.example")).toHaveAttribute("aria-selected", "false")
			yield* play.expect(card("first.example")).toHaveAttribute("aria-selected", "true")
			// ⌃` steps back. Past the start tab's card, the last, both keys wrap.
			press("⌃`")
			yield* publish
			yield* play.expect(card("third.example")).toHaveAttribute("aria-selected", "true")
			press("⌃⇥")
			press("⌃⇥")
			press("⌃⇥")
			yield* publish
			yield* play.expect(card("second.example")).toHaveAttribute("aria-selected", "true")
			press("⌃`")
			press("⌃`")
			yield* publish
			yield* play.expect(card("first.example")).toHaveAttribute("aria-selected", "true")
			release()
			yield* publish
			expect(browser.activeTabId()).toBe(first)
			yield* play.expect(switcher).toBeAbsent()
			// Let go, ⌃` is the page's again.
			expect(lastShortcuts(memory.commands)!.shortcuts).not.toContain("⌃`")

			// Escape leaves the tab where it was.
			press("⌃⇥")
			yield* TestClock.adjust(200)
			yield* publish
			yield* play.expect(card("second.example")).toHaveAttribute("aria-selected", "true")
			yield* play.keydown("document", "Escape")
			yield* publish
			yield* play.expect(switcher).toBeAbsent()
			release()
			yield* publish
			expect(browser.activeTabId()).toBe(first)
			expect(third).not.toBe(first)
		}),
	))

it("rebinds a shortcut from the keys pressed, keeps it after a restart and finds it by its keys", () =>
	withBrowserPlay(
		({ play, memory }, browser) =>
			Effect.gen(function* () {
				browser.runUserAction("ShowSettings", "Ui")
				yield* publish
				yield* play.click(HtmlLocator.role("tab", { name: "Shortcuts" }))
				yield* publish

				// "command f" finds Find by its keys, and nothing that only shares a letter.
				yield* play.type(field("Search shortcuts"), "command f")
				yield* publish
				yield* play.expect(button("Find shortcut")).toExist()
				yield* play.expect(button("Find Next shortcut")).toBeAbsent()
				yield* play.expect(button("Copy URL shortcut")).toBeAbsent()

				yield* play.click(button("Find shortcut"))
				yield* publish
				yield* play.expect(button("Find shortcut")).toHaveAttribute("aria-pressed", "true")
				expect(memory.commands.findLast((c) => c.op === "recordKeys")).toMatchObject({ value: true })
				const win = memory.commands.find((c) => c.op === "window")!
				// Keys without ⌘ or ⌃ are not a shortcut: still listening.
				memory.emit({ _tag: "Keys", id: win.id, key: "E" })
				yield* publish
				yield* play.expect(button("Find shortcut")).toHaveAttribute("aria-pressed", "true")
				memory.emit({ _tag: "Keys", id: win.id, key: "⌘E" })
				yield* publish
				expect(browser.state().keyBindings.keys).toEqual({ FindInPage: "⌘E" })
				expect(browser.state().recordingShortcut).toBeNull()
				expect(memory.commands.findLast((c) => c.op === "recordKeys")).toMatchObject({ value: false })
				const keys = lastShortcuts(memory.commands)!
				expect(keys.pageFirst).toContain("⌘E")
				expect(keys.shortcuts).not.toContain("⌘F")

				// The old keys no longer find it; the new ones do.
				yield* play.type(field("Search shortcuts"), "command e")
				yield* publish
				yield* play.expect(button("Find shortcut")).toExist()
				yield* play.type(field("Search shortcuts"), "command f")
				yield* publish
				yield* play.expect(button("Find shortcut")).toBeAbsent()

				yield* play.type(field("Search shortcuts"), "close tab")
				yield* publish
				yield* play.change(field("Close Tab priority"), "UseBoth")
				yield* publish
				expect(browser.state().keyBindings.priorities).toEqual({ CloseTab: "UseBoth" })
				expect(lastShortcuts(memory.commands)!.useBoth).toEqual(["⌘W"])
			}),
		"Memory",
		{
			afterRestart: ({ play, memory }, browser) =>
				Effect.gen(function* () {
					expect(browser.state().keyBindings).toEqual({
						keys: { FindInPage: "⌘E" },
						priorities: { CloseTab: "UseBoth" },
					})
					expect(lastShortcuts(memory.commands)!.useBoth).toEqual(["⌘W"])
					browser.runUserAction("ShowSettings", "Ui")
					yield* publish
					yield* play.click(HtmlLocator.role("tab", { name: "Shortcuts" }))
					yield* publish
					yield* play.type(field("Search shortcuts"), "find")
					yield* publish
					// Delete while listening leaves it without keys; Reset brings Bark's back.
					yield* play.click(button("Find shortcut"))
					yield* publish
					const win = memory.commands.findLast(
						(c) => c.op === "window" && "role" in c && c.role === "main",
					)!
					memory.emit({ _tag: "Keys", id: win.id, key: "⌫" })
					yield* publish
					expect(browser.state().keyBindings.keys).toEqual({ FindInPage: null })
					yield* play.expect(button("Find shortcut")).toHaveText("None")
					yield* play.click(button("Reset Find shortcut"))
					yield* publish
					expect(browser.state().keyBindings.keys).toEqual({})
					expect(lastShortcuts(memory.commands)!.pageFirst).toContain("⌘F")
				}),
		},
	))

it("gives a Use Both shortcut to the page first and to Bark when pressed again after the page kept it", () =>
	withBrowserPlay(({ memory }, browser) =>
		Effect.gen(function* () {
			const kept = browser.openTab("https://docs.example/", true, "Today")
			yield* publish
			browser.run({ _tag: "SetShortcutPriority", id: "CloseTab", priority: "UseBoth" })
			yield* publish
			const win = memory.commands.find((c) => c.op === "window")!

			// The page kept the press: nothing closes, the toast offers the next press.
			memory.emit({ _tag: "ShortcutToPage", id: win.id, key: "⌘W" })
			yield* TestClock.adjust(500)
			yield* publish
			expect(browser.state().tabs.some((t) => t.id === kept)).toBe(true)
			expect(browser.state().toast).toMatchObject({
				kind: "PressAgain",
				keys: "⌘W",
				title: "Close Tab",
			})
			expect(memory.commands.findLast((c) => c.op === "offerShortcut")).toMatchObject({
				id: win.id,
				key: "⌘W",
			})
			memory.emit({ _tag: "Shortcut", id: win.id, key: "⌘W" })
			yield* publish
			expect(browser.state().tabs.some((t) => t.id === kept)).toBe(false)
			// Done as asked, the toast no longer asks.
			expect(browser.state().toast?.kind).not.toBe("PressAgain")

			// The page handed the press back: Bark closes the tab at once and offers nothing.
			const left = browser.openTab("https://left.example/", true, "Today")
			yield* TestClock.adjust(2_000)
			yield* publish
			const offers = memory.commands.filter((c) => c.op === "offerShortcut").length
			memory.emit({ _tag: "ShortcutToPage", id: win.id, key: "⌘W" })
			memory.emit({ _tag: "Shortcut", id: win.id, key: "⌘W" })
			yield* TestClock.adjust(500)
			yield* publish
			expect(browser.state().tabs.some((t) => t.id === left)).toBe(false)
			expect(memory.commands.filter((c) => c.op === "offerShortcut")).toHaveLength(offers)
			expect(browser.state().toast?.kind).not.toBe("PressAgain")
		}),
	))

it("offers a Use Both shortcut again when the page kept it under an overlay that left it the keyboard", () =>
	withBrowserPlay(({ memory }, browser) =>
		Effect.gen(function* () {
			const kept = browser.openTab("https://docs.example/", true, "Today")
			yield* publish
			browser.run({ _tag: "SetShortcutPriority", id: "CloseTab", priority: "UseBoth" })
			// The find bar stays open while the page has the keyboard back (a click into the page).
			browser.runUserAction("FindInPage", "Ui")
			yield* publish
			expect(browser.state().overlay?._tag).toBe("Find")
			const win = memory.commands.find((c) => c.op === "window")!
			const offers = memory.commands.filter((c) => c.op === "offerShortcut").length

			memory.emit({ _tag: "ShortcutToPage", id: win.id, key: "⌘W" })
			yield* TestClock.adjust(500)
			yield* publish
			expect(browser.state().tabs.some((t) => t.id === kept)).toBe(true)
			expect(memory.commands.filter((c) => c.op === "offerShortcut")).toHaveLength(offers + 1)
			expect(memory.commands.findLast((c) => c.op === "offerShortcut")).toMatchObject({
				id: win.id,
				key: "⌘W",
			})
			memory.emit({ _tag: "Shortcut", id: win.id, key: "⌘W" })
			yield* publish
			expect(browser.state().tabs.some((t) => t.id === kept)).toBe(false)
		}),
	))

it("goes straight to the tab before from the menu, with no switcher to let go of", () =>
	withBrowserPlay(({ play }, browser) =>
		Effect.gen(function* () {
			const before = browser.openTab("https://before.example/", true, "Today")
			yield* publish
			browser.openTab("https://after.example/", true, "Today")
			yield* publish
			browser.runUserAction("RecentTab", "Menu")
			yield* TestClock.adjust(200)
			yield* publish
			expect(browser.activeTabId()).toBe(before)
			yield* play.expect(switcher).toBeAbsent()
			expect(browser.state().overlay).toBeNull()
		}),
	))

it("stops listening for keys when another overlay takes Settings' place", () =>
	withBrowserPlay(({ play, memory }, browser) =>
		Effect.gen(function* () {
			browser.runUserAction("ShowSettings", "Ui")
			yield* publish
			yield* play.click(HtmlLocator.role("tab", { name: "Shortcuts" }))
			yield* publish
			yield* play.click(button("Find shortcut"))
			yield* publish
			expect(browser.state().recordingShortcut).toBe("FindInPage")
			browser.runUserAction("ShowShortcuts", "Menu")
			yield* publish
			expect(browser.state().overlay?._tag).toBe("Shortcuts")
			expect(browser.state().recordingShortcut).toBeNull()
			expect(memory.commands.findLast((c) => c.op === "recordKeys")).toMatchObject({ value: false })
			const win = memory.commands.find((c) => c.op === "window")!
			memory.emit({ _tag: "Keys", id: win.id, key: "⌫" })
			yield* publish
			expect(browser.state().keyBindings.keys).toEqual({})
		}),
	))

it("leaves tabs restored at launch out of the switcher until they are shown again", () =>
	withBrowserPlay(
		(_, browser) =>
			Effect.gen(function* () {
				browser.openTab("https://first.example/", true, "Today")
				yield* publish
				browser.openTab("https://second.example/", true, "Today")
				yield* publish
				browser.openTab("https://third.example/", true, "Today")
				yield* publish
			}),
		"Memory",
		{
			afterRestart: ({ play, memory }, browser) =>
				Effect.gen(function* () {
					const win = memory.commands.findLast(
						(c) => c.op === "window" && "role" in c && c.role === "main",
					)!
					const press = () => memory.emit({ _tag: "Shortcut", id: win.id, key: "⌃⇥" })
					const release = () => memory.emit({ _tag: "ControlReleased", id: win.id })
					/** The switcher's cards, or none when it has nothing to switch to. */
					const shown = () => {
						const overlay = browser.state().overlay
						return overlay !== null && overlay._tag === "TabSwitcher" ? overlay.tabs : []
					}
					const [first, second] = ["first.example", "second.example"].map(
						(host) => browser.state().tabs.find((tab) => tab.url.includes(host))!.id,
					)
					// Tabs nobody has looked at since launch have no card, however recent they were before.
					press()
					yield* TestClock.adjust(200)
					yield* publish
					expect(shown()).not.toContain(first)
					expect(shown()).not.toContain(second)
					yield* play.expect(card("first.example")).toBeAbsent()
					release()
					yield* publish

					// Shown again, one has its card back; the other still has none.
					browser.run({ _tag: "SelectTab", id: first! })
					yield* publish
					const front = browser.state().tabs.find((tab) => tab.url.includes("third.example"))!.id
					browser.run({ _tag: "SelectTab", id: front })
					yield* publish
					press()
					yield* TestClock.adjust(200)
					yield* publish
					expect(shown()).toContain(first)
					expect(shown()).not.toContain(second)
					release()
					yield* publish
					expect(browser.activeTabId()).toBe(first)
				}),
		},
	))

it("stops listening for keys when Settings goes to another section or the search is pressed", () =>
	withBrowserPlay(({ play }, browser) =>
		Effect.gen(function* () {
			const listen = Effect.gen(function* () {
				browser.runUserAction("ShowSettings", "Ui")
				yield* publish
				yield* play.click(HtmlLocator.role("tab", { name: "Shortcuts" }))
				yield* publish
				yield* play.click(button("Find shortcut"))
				yield* publish
				expect(browser.state().recordingShortcut).toBe("FindInPage")
			})
			yield* listen
			browser.runUserAction("ClearBrowsingData", "Menu")
			yield* publish
			expect(browser.state().overlay).toMatchObject({ _tag: "Settings", section: "Privacy" })
			expect(browser.state().recordingShortcut).toBeNull()

			browser.run({ _tag: "CloseOverlay" })
			yield* publish
			yield* listen
			yield* play.fire(field("Search shortcuts"), "pointerdown")
			yield* publish
			expect(browser.state().recordingShortcut).toBeNull()
			// Focus reaching the search by any way, and a reset of the keys listened for, stop it too.
			yield* play.click(button("Find shortcut"))
			yield* publish
			yield* play.fire(field("Search shortcuts"), "focus")
			yield* publish
			expect(browser.state().recordingShortcut).toBeNull()
			yield* play.click(button("Find shortcut"))
			yield* publish
			browser.run({ _tag: "ResetShortcut", id: "FindInPage" })
			yield* publish
			expect(browser.state().recordingShortcut).toBeNull()
		}),
	))
