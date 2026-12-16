import { SPLIT_GAP } from "@bark/protocol"
import { expect, it } from "vitest"
import { Effect } from "effect"
import { runeFlow, waitForPatch } from "./flow.ts"

// Rune's host dispatches SelectTab itself, before the tab row's click handler.
it("wakes a sleeping pin from its row with the original history intact", () =>
	runeFlow(({ browser, clickShell, shell, capture }) =>
		Effect.gen(function* () {
			const id = browser.openTab("https://first.example/", true, "Pinned")
			const pin = () => browser.state().tabs.find((t) => t.id === id)
			yield* waitForPatch(() => expect(pin()?.title).toBe("first.example"))
			browser.run({ _tag: "NavigateTab", id, input: "https://second.example/" })
			yield* waitForPatch(() =>
				expect(pin()).toMatchObject({ title: "second.example", canGoBack: true }),
			)
			yield* clickShell("Close second.example")
			yield* waitForPatch(() => {
				expect(pin()?.asleep).toBe(true)
				expect([...shell.nodes.values()].some((n) => n.attrs.label === "Unpin second.example")).toBe(
					true,
				)
			})
			expect(browser.activeTabId()).not.toBe(id)
			capture("sleeping-pin")
			yield* clickShell("second.example")
			yield* waitForPatch(() => {
				expect(browser.activeTabId()).toBe(id)
				expect(pin()).toMatchObject({ zone: "Pinned", asleep: false, canGoBack: true })
				const back = [...shell.nodes.values()].find((n) => n.attrs.label === "Back")
				expect(back).toBeDefined()
				expect(back?.attrs.disabled).toBeUndefined()
				expect([...shell.nodes.values()].some((n) => n.attrs.label === "Close second.example")).toBe(
					true,
				)
			})
			yield* clickShell("Back")
			yield* waitForPatch(() =>
				expect(pin()).toMatchObject({ url: "https://first.example/", canGoForward: true }),
			)
			expect(browser.state().tabs.filter((t) => t.zone === "Pinned")).toHaveLength(1)
		}),
	))

it("keeps the split when changing panes, resizes the pair and resets it on double click", () =>
	runeFlow(({ browser, clickShell, shell, capture }) =>
		Effect.gen(function* () {
			const right = browser.openTab("https://right.example/", true, "Today")
			const left = browser.openTab("https://left.example/", true, "Today")
			browser.run({ _tag: "SplitWithTab", id: right, side: "Right" })
			const split = () => browser.state().splits[0]
			const focusedShare = () =>
				[...shell.nodes.values()].find((n) => n.attrs.class === "split-pane focused")?.attrs.grow
			const id = yield* waitForPatch(() => {
				const divider = [...shell.nodes.values()].find((n) => n.attrs.class === "split-divider")
				expect(divider).toBeDefined()
				return divider!.id
			})
			expect(split()?.tabs).toEqual([left, right])
			expect(browser.activeTabId()).toBe(right)
			yield* clickShell("left.example")
			yield* waitForPatch(() => expect(browser.activeTabId()).toBe(left))
			expect(shell.input({ id, kind: "splitStart" })).toBe(true)
			expect(shell.input({ id, kind: "split", x: 125, width: 1000 + SPLIT_GAP })).toBe(true)
			expect(shell.input({ id, kind: "splitEnd" })).toBe(true)
			yield* waitForPatch(() => {
				expect(split()?.sizes).toEqual([0.625, 0.375])
				expect(focusedShare()).toBe("1.25")
			})
			yield* clickShell("right.example")
			yield* waitForPatch(() => {
				expect(browser.activeTabId()).toBe(right)
				expect(focusedShare()).toBe("0.75")
			})
			expect(split()).toMatchObject({ tabs: [left, right], sizes: [0.625, 0.375] })
			capture("resized-split")
			expect(shell.input({ id, kind: "dblclick" })).toBe(true)
			yield* waitForPatch(() => {
				expect(split()?.sizes).toEqual([0.5, 0.5])
				expect(focusedShare()).toBe("1")
			})
		}),
	))

it("folds Pinned independently of the profile menu and keeps it folded during a drag", () =>
	runeFlow(
		({ browser, clickShell, shell, capture }) =>
			Effect.gen(function* () {
				browser.openTab("https://kept.example/", true, "Pinned")
				browser.openTab("https://today.example/", true, "Today")
				const find = (label: string) => [...shell.nodes.values()].find((n) => n.attrs.label === label)
				yield* waitForPatch(() => expect(find("kept.example")).toBeDefined())
				yield* clickShell("Collapse Pinned")
				yield* waitForPatch(() => {
					expect(find("Expand Pinned")).toBeDefined()
					expect(find("kept.example")).toBeUndefined()
					expect(browser.state().profiles[0]?.pinnedCollapsed).toBe(true)
				})
				const row = [...shell.nodes.values()].find((n) => n.attrs.virtual)!.children[0]!
				expect(shell.input({ id: row, kind: "dragstart" })).toBe(true)
				yield* waitForPatch(() =>
					expect(
						[...shell.nodes.values()].some((n) => n.attrs.class === "favorites-zone empty"),
					).toBe(true),
				)
				expect(find("kept.example")).toBeUndefined()
				expect(shell.input({ id: row, kind: "dragend" })).toBe(true)
				capture("pinned-folded")
				yield* clickShell("Expand Pinned")
				yield* waitForPatch(() => expect(find("kept.example")).toBeDefined())
				yield* clickShell("Settings for " + browser.state().profiles[0]!.name)
				yield* waitForPatch(() => expect(browser.state().menu).not.toBeNull())
				expect(browser.state().profiles[0]?.pinnedCollapsed).toBe(false)
			}),
		{ desktop: { drawsMenus: true } },
	))
