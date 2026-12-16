import { expect, it } from "vitest"
import { Effect } from "effect"
import { runeFlow, waitForPatch } from "./flow.ts"

// Rune's host sends SelectTab itself on a tab's click; a ⌘- or ⇧-click must leave that to the sidebar.
it("picks tabs with ⌘- and ⇧-click without leaving the open one, and opens their shared menu", () =>
	runeFlow(({ browser, shell, overlay, capture, click }) =>
		Effect.gen(function* () {
			const a = browser.openTab("https://alpha.example/", true, "Today")
			const b = browser.openTab("https://beta.example/", true, "Today")
			const c = browser.openTab("https://gamma.example/", true, "Today")
			const d = browser.openTab("https://delta.example/", true, "Today")
			const node = (label: string) =>
				waitForPatch(() => {
					const found = [...shell.nodes.values()].find((n) => n.attrs.label === label)
					if (!found) throw new Error("Missing shell control: " + label)
					return found.id
				})
			const picked = () =>
				[...shell.nodes.values()].filter((n) => n.attrs.class?.split(" ").includes("picked")).length
			// A picked row's button says so to the host, which chooses it on release: a drag from it carries them all.
			const held = () =>
				[...shell.nodes.values()].filter((n) => n.attrs.class?.split(" ").includes("in-picks")).length
			yield* waitForPatch(() => expect(browser.activeTabId()).toBe(d))
			capture("picks-0-before")

			expect(shell.input({ id: yield* node("gamma.example"), kind: "click", meta: true })).toBe(true)
			yield* waitForPatch(() => expect(picked()).toBe(2))
			expect(browser.activeTabId()).toBe(d)
			capture("picks-1-command-click")

			expect(shell.input({ id: yield* node("alpha.example"), kind: "click", shift: true })).toBe(true)
			yield* waitForPatch(() => expect(picked()).toBe(4))
			expect(held()).toBe(4)
			expect(browser.activeTabId()).toBe(d)
			capture("picks-2-shift-click")

			// The right click lands on the row's button and goes up to the row, as in the DOM.
			expect(
				shell.input({ id: yield* node("alpha.example"), kind: "contextmenu", x: 120, y: 300 }),
			).toBe(true)
			yield* waitForPatch(() =>
				expect(
					[...overlay.nodes.values()].some((n) => n.attrs.label === "New Folder with 4 Items"),
				).toBe(true),
			)
			capture("picks-3-menu")

			yield* click("New Folder with 4 Items")
			yield* waitForPatch(() => {
				const folder = browser.state().folders[0]
				expect(folder).toBeDefined()
				expect(
					browser
						.state()
						.tabs.filter((tab) => tab.folder === folder?.id)
						.map((tab) => tab.id),
				).toEqual([d, c, b, a])
			})
			capture("picks-4-folder")
		}),
	))
