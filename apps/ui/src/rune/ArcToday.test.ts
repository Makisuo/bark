import { expect, it } from "vitest"
import { Effect } from "effect"
import { memoryBrowser } from "../../../shell/src/engine/portable/test-browser.ts"
import { ARC_TODAY, arcFrom } from "../../../shell/src/engine/trial/arc-fixture.ts"
import { runeFlow, waitForPatch } from "./flow.ts"

it("imports Arc's Today tabs into Today and its Archive into the profile's", () =>
	runeFlow(
		({ browser, action, click, control, shell, capture }) =>
			Effect.gen(function* () {
				action("ImportFromArc")
				yield* control("Import 7 Tabs & the Archive")
				capture("1-arc-today-sheet")
				yield* click("Import 7 Tabs & the Archive")
				yield* waitForPatch(() =>
					expect(browser.state().arcImport).toMatchObject({ today: 5, archived: 6 }),
				)
				const labels = () => [...shell.nodes.values()].map((node) => node.attrs.label)
				yield* waitForPatch(() => expect(labels()).toEqual(expect.arrayContaining(["Standup notes"])))
				capture("2-arc-today-imported")
			}),
		{ runtime: memoryBrowser({ arc: arcFrom(ARC_TODAY.sidebar, ARC_TODAY.archive) }) },
	))
