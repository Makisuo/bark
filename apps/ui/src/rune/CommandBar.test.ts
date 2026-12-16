/**
 * The command bar's scopes through the whole browser, as Rune draws them: `%` Tab to the tabs, a site's
 * keyword and Tab to its search, Tab on the empty field to the actions, and ⌃J to move the highlight.
 * Each flow takes few captures: the harness gives a flow four seconds, and each capture renders twice.
 */
import { Effect } from "effect"
import { expect, it } from "vitest"
import { runeFlow, waitForPatch } from "./flow.ts"

const FIELD = "Search or enter URL"

type Flow = Parameters<Parameters<typeof runeFlow>[0]>[0]

const helpers = ({ overlay, action }: Flow) => {
	const parts = (name: string) =>
		[...overlay.nodes.values()].filter((node) => node.attrs.class?.split(" ").includes(name))
	return {
		parts,
		pill: () => parts("palette-scope-pill")[0]?.attrs,
		highlighted: () => parts("highlighted")[0]?.attrs.label ?? "",
		open: () =>
			Effect.gen(function* () {
				action("NewTab")
				yield* waitForPatch(() => expect(parts("palette-layer")[0]?.attrs.class).toContain("open"))
			}),
	}
}

it("narrows to this profile's tabs with % and Tab, and leaves them with Escape", () =>
	runeFlow(
		(flow) =>
			Effect.gen(function* () {
				const { parts, pill, open } = helpers(flow)
				yield* open()
				yield* flow.fill(FIELD, "%")
				yield* waitForPatch(() => expect(parts("palette-scope-hint")).toHaveLength(1))
				flow.capture("01-percent-offers-tabs")
				yield* flow.press(FIELD, "Tab")
				yield* waitForPatch(() => expect(pill()).toBeDefined())
				flow.capture("02-tabs-scope")
				yield* flow.press(FIELD, "Escape")
				yield* waitForPatch(() => expect(pill()).toBeUndefined())
				// Escape left the scope, not the palette: it is still open, on its field, for another Escape.
				expect(parts("palette-layer")[0]?.attrs.class).toContain("open")
				expect(flow.browser.state().overlay?._tag).toBe("Palette")
				yield* flow.press(FIELD, "Escape")
				yield* waitForPatch(() => expect(flow.browser.state().overlay).toBeNull())
			}),
		{ pins: 3 },
	))

// ⌃J is Arc's on macOS alone: elsewhere Ctrl+letters are the app's own shortcuts (`palette-keys.ts`).
it.runIf(process.platform === "darwin")("moves the highlight with ⌃J", () =>
	runeFlow(
		(flow) =>
			Effect.gen(function* () {
				const { pill, highlighted, open } = helpers(flow)
				yield* open()
				yield* flow.fill(FIELD, "%")
				yield* flow.press(FIELD, "Tab")
				yield* waitForPatch(() => expect(pill()).toBeDefined())
				const first = highlighted()
				const id = yield* waitForPatch(() => {
					const found = flow.overlay.doc.find(FIELD)
					if (found === undefined) throw new Error("no field")
					return found
				})
				expect(flow.overlay.doc.input({ id, kind: "keydown", value: "j", ctrl: true })).toBe(true)
				yield* waitForPatch(() => expect(highlighted()).not.toBe(first))
				flow.capture("03-ctrl-j-moves")
			}),
		{ pins: 3 },
	),
)

it("searches a site in its colour after its keyword and Tab", () =>
	runeFlow(
		(flow) =>
			Effect.gen(function* () {
				const { parts, pill, open } = helpers(flow)
				yield* open()
				yield* flow.fill(FIELD, "you")
				yield* waitForPatch(() => expect(parts("palette-scope-hint")).toHaveLength(1))
				flow.capture("04-youtube-offered")
				yield* flow.press(FIELD, "Tab")
				yield* waitForPatch(() => expect(pill()?.fill).toBe("#FF0000"))
				yield* flow.fill(FIELD, "lofi beats")
				yield* waitForPatch(() => expect(parts("palette-row")).toHaveLength(1))
				flow.capture("05-youtube-search")
				yield* flow.press(FIELD, "Enter")
				yield* waitForPatch(() => {
					const state = flow.browser.state()
					expect(state.tabs.find((tab) => tab.id === state.activeTabId)?.url).toBe(
						"https://www.youtube.com/results?search_query=lofi%20beats",
					)
				})
			}),
		{ pins: 1 },
	))

it("narrows to the actions with Tab on the empty field", () =>
	runeFlow(
		(flow) =>
			Effect.gen(function* () {
				const { pill, highlighted, open } = helpers(flow)
				yield* open()
				yield* flow.press(FIELD, "Tab")
				yield* waitForPatch(() => expect(pill()).toBeDefined())
				yield* flow.fill(FIELD, "reload")
				yield* waitForPatch(() => expect(highlighted()).toContain("Reload"))
				flow.capture("06-actions-scope")
			}),
		{ pins: 1 },
	))
