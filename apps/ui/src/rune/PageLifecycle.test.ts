import { expect, it } from "vitest"
import { Effect } from "effect"
import type { MessageBox } from "../../../../packages/engine/src/Desktop.ts"
import { runeFlow, waitForPatch } from "./flow.ts"

// A page that asks before it is left (Discord signs out in its unload) keeps its tab on Stay, and closes
// on Leave once its unload ran, in the shell Rune draws.
it("closes a tab through its page's Leave this site? question: Stay keeps the row, Leave removes it", () => {
	const questions: Array<string> = []
	let leave = false
	return runeFlow(
		({ browser, memory, clickShell, shell, capture }) =>
			Effect.gen(function* () {
				const id = browser.openTab("https://discord.example/", true, "Today")
				const row = () =>
					[...shell.nodes.values()].some((n) => n.attrs.label === "Close discord.example")
				yield* waitForPatch(() => expect(row()).toBe(true))
				memory.asking.add(Number(browser.contentsOf(id)!.id))
				capture("leave-site-open")
				yield* clickShell("Close discord.example")
				yield* waitForPatch(() => expect(questions).toEqual(["Leave this site?"]))
				// Stay: the row is still there, the page still live.
				yield* waitForPatch(() => expect(row()).toBe(true))
				expect(browser.contentsOf(id)?.isDestroyed()).toBe(false)
				capture("leave-site-stayed")
				leave = true
				yield* clickShell("Close discord.example")
				yield* waitForPatch(() => expect(row()).toBe(false))
				expect(questions).toEqual(["Leave this site?", "Leave this site?"])
				expect(browser.state().tabs.some((tab) => tab.id === id)).toBe(false)
				capture("leave-site-left")
			}),
		{
			desktop: {
				ask: (_: unknown, box: MessageBox) =>
					Effect.sync(() => {
						questions.push(box.message)
						return leave ? 0 : 1
					}),
			},
		},
	)
})
