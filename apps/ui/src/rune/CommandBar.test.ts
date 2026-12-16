/**
 * The command bar's scopes through the whole browser, as Rune draws them: `%` Tab to the tabs, a site's
 * keyword and Tab to its search, Tab on the empty field to the actions, and ⌃J to move the highlight.
 */
import { Effect } from "effect"
import { expect, it } from "vitest"
import { runeFlow, waitForPatch } from "./flow.ts"

const FIELD = "Search or enter URL"

it("narrows the command bar to tabs, a site and the actions, and searches the site", () =>
	runeFlow(
		({ browser, action, fill, press, capture, overlay }) =>
			Effect.gen(function* () {
				const parts = (name: string) =>
					[...overlay.nodes.values()].filter((node) => node.attrs.class?.split(" ").includes(name))
				const pill = () => parts("palette-scope-pill")[0]?.attrs
				const highlighted = () => parts("highlighted")[0]?.attrs.label ?? ""
				const opened = () =>
					waitForPatch(() => expect(parts("palette-layer")[0]?.attrs.class).toContain("open"))
				action("NewTab")
				yield* opened()
				capture("01-open")
				yield* fill(FIELD, "%")
				yield* waitForPatch(() => expect(parts("palette-scope-hint")).toHaveLength(1))
				capture("02-percent-offers-tabs")
				yield* press(FIELD, "Tab")
				yield* waitForPatch(() => expect(pill()).toBeDefined())
				capture("03-tabs-scope")
				const first = highlighted()
				const id = yield* waitForPatch(() => {
					const found = overlay.doc.find(FIELD)
					if (found === undefined) throw new Error("no field")
					return found
				})
				expect(overlay.doc.input({ id, kind: "keydown", value: "j", ctrl: true })).toBe(true)
				yield* waitForPatch(() => expect(highlighted()).not.toBe(first))
				capture("04-ctrl-j-moves")
				yield* press(FIELD, "Escape")
				yield* waitForPatch(() => expect(pill()).toBeUndefined())
				yield* fill(FIELD, "you")
				yield* waitForPatch(() => expect(parts("palette-scope-hint")).toHaveLength(1))
				capture("05-youtube-offered")
				yield* press(FIELD, "Tab")
				yield* waitForPatch(() => expect(pill()?.fill).toBe("#FF0000"))
				capture("06-youtube-scope")
				yield* fill(FIELD, "lofi beats")
				yield* waitForPatch(() => expect(parts("palette-row")).toHaveLength(1))
				capture("07-youtube-search")
				yield* press(FIELD, "Enter")
				yield* waitForPatch(() => {
					const state = browser.state()
					expect(state.tabs.find((tab) => tab.id === state.activeTabId)?.url).toBe(
						"https://www.youtube.com/results?search_query=lofi%20beats",
					)
				})
				yield* waitForPatch(() =>
					expect(parts("palette-layer")[0]?.attrs.class).not.toContain("open"),
				)
				action("NewTab")
				yield* opened()
				yield* press(FIELD, "Tab")
				yield* waitForPatch(() => expect(pill()).toBeDefined())
				yield* fill(FIELD, "reload")
				yield* waitForPatch(() => expect(highlighted()).toContain("Reload"))
				capture("08-actions-scope")
			}),
		{ pins: 3 },
	))
