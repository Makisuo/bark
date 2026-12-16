import { expect, it } from "vitest"
import { Effect } from "effect"
import { memoryBrowser } from "../../../shell/src/engine/portable/test-browser.ts"
import { ARC_SPLITS, arcFrom } from "../../../shell/src/engine/trial/arc-fixture.ts"
import { runeFlow, waitForPatch } from "./flow.ts"

it("imports Arc's pinned split views as one split row each in the sidebar", () =>
	runeFlow(
		({ browser, action, click, control, shell, capture }) =>
			Effect.gen(function* () {
				action("ImportFromArc")
				yield* control("Import 9 Tabs")
				capture("1-arc-sheet")
				yield* click("Import 9 Tabs")
				yield* waitForPatch(() => expect(browser.state().arcImport?._tag).toBe("Done"))
				expect(browser.state().splits).toHaveLength(2)
				const labels = () => [...shell.nodes.values()].map((node) => node.attrs.label)
				yield* waitForPatch(() =>
					expect(labels()).toEqual(expect.arrayContaining(["Docs", "Tracker"])),
				)
				capture("2-imported")
			}),
		{ runtime: memoryBrowser({ arc: arcFrom(ARC_SPLITS) }) },
	))
