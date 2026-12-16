import { SPLIT_GAP } from "@bark/protocol"
import { expect, it } from "vitest"
import { Effect } from "effect"
import { runeFlow, waitForPatch } from "./flow.ts"

// Rune's host dispatches SelectTab itself, before the tab row's click handler.
it("shows a pinned tab away from its page, takes it back from its icon, and closes it home", () =>
	runeFlow(({ browser, clickShell, shell, capture }) =>
		Effect.gen(function* () {
			const labelled = (label: string) => [...shell.nodes.values()].find((n) => n.attrs.label === label)
			const id = browser.openTab("https://first.example/", true, "Pinned")
			const pin = () => browser.state().tabs.find((t) => t.id === id)
			yield* waitForPatch(() => expect(pin()?.title).toBe("first.example"))
			capture("pinned-home")
			browser.run({ _tag: "NavigateTab", id, input: "https://second.example/" })
			// Away: its icon and a slash are the way back, then the page it is on.
			const home = yield* waitForPatch(() => {
				expect(pin()).toMatchObject({ title: "second.example", away: true, canGoBack: true })
				const found = labelled("Back to Pinned URL: first.example")
				expect(found).toBeDefined()
				expect([...shell.nodes.values()].some((n) => n.attrs.glyph === "icon-slash")).toBe(true)
				return found!.id
			})
			capture("pinned-away")
			expect(shell.input({ id: home, kind: "mouseenter" })).toBe(true)
			yield* waitForPatch(() => {
				expect([...shell.nodes.values()].some((n) => n.text === "Back to Pinned URL")).toBe(true)
				expect(labelled("Close second.example and Keep It Pinned")).toBeUndefined()
			})
			capture("pinned-away-hover")
			expect(shell.input({ id: home, kind: "click" })).toBe(true)
			yield* waitForPatch(() => {
				expect(pin()).toMatchObject({ url: "https://first.example/", away: false, canGoBack: true })
				expect(labelled("Back to Pinned URL: first.example")).toBeUndefined()
			})
			capture("pinned-back-home")

			// Away again, Close and Keep Pinned unloads it back on its pinned page.
			browser.run({ _tag: "NavigateTab", id, input: "https://second.example/" })
			yield* waitForPatch(() => expect(pin()?.away).toBe(true))
			const keep = yield* waitForPatch(() => {
				const found = labelled("Close second.example and Keep It Pinned")
				expect(found?.attrs.title).toBe("Close and Keep Pinned ⌘W")
				return found!
			})
			expect(keep.attrs.class).toContain("keeps")
			yield* clickShell("Close second.example and Keep It Pinned")
			yield* waitForPatch(() => {
				expect(pin()).toMatchObject({
					asleep: true,
					url: "https://first.example/",
					away: false,
					canGoBack: false,
				})
				expect(labelled("Archive first.example")?.attrs.title).toBe("Archive This Tab")
			})
			expect(browser.activeTabId()).not.toBe(id)
			capture("pinned-closed-home")
			yield* clickShell("first.example")
			yield* waitForPatch(() => {
				expect(browser.activeTabId()).toBe(id)
				expect(pin()).toMatchObject({ zone: "Pinned", asleep: false, url: "https://first.example/" })
			})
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
