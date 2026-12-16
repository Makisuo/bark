/**
 * The command bar's scopes through the whole browser, as Rune draws them: `%` Tab to the tabs, a site's
 * keyword and Tab to its search, Tab on the empty field to the actions, and ⌃J to move the highlight.
 * Each flow takes few captures: the harness gives a flow four seconds, and each capture renders twice.
 */
import { Effect } from "effect"
import { expect, it } from "vitest"
import { memoryBrowser } from "../../../shell/src/engine/portable/test-browser.ts"
import { SearchSuggest } from "../../../shell/src/search-suggest.ts"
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
		/** Clicks the result row whose words include `text`. */
		clickRow: (text: string) =>
			Effect.gen(function* () {
				const row = yield* waitForPatch(() => {
					const found = parts("palette-row").find((each) => each.attrs.label?.includes(text))
					if (found === undefined) throw new Error("No row of " + text)
					return found
				})
				expect(overlay.doc.input({ id: row.id, kind: "click" })).toBe(true)
			}),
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

it("asks before it shows the engine's suggestions, then lists them", () =>
	runeFlow(
		(flow) =>
			Effect.gen(function* () {
				const { parts, open, clickRow } = helpers(flow)
				const rows = () => parts("palette-row").map((row) => row.attrs.label ?? "")
				yield* open()
				yield* flow.fill(FIELD, "green tea")
				yield* waitForPatch(() => expect(rows().join(" ")).toContain("Show suggestions from Google"))
				flow.capture("07-suggestions-notice")
				yield* clickRow("Show suggestions from Google")
				yield* waitForPatch(() => expect(rows().join(" ")).toContain("green tea latte"))
				flow.capture("08-suggestions")
			}),
		{
			pins: 1,
			runtime: memoryBrowser({
				searchSuggest: SearchSuggest.answering({
					"green tea": ["green tea latte", "green tea benefits"],
				}),
			}),
		},
	))

it("searches a keyword added in Settings after it and Tab", () =>
	runeFlow(
		(flow) =>
			Effect.gen(function* () {
				const { pill, open, parts } = helpers(flow)
				flow.action("ShowSettings")
				yield* flow.fill("Keyword", "bug")
				yield* flow.fill("Keyword name", "Bugs")
				yield* flow.fill("Keyword address", "https://bugs.example/?q=%s")
				yield* flow.click("Add")
				yield* waitForPatch(() => expect(flow.browser.state().siteSearches).toHaveLength(1))
				yield* flow.control("Remove bug")
				flow.capture("09-settings-keyword")
				yield* open()
				yield* flow.fill(FIELD, "bug")
				yield* flow.press(FIELD, "Tab")
				yield* waitForPatch(() => expect(pill()).toBeDefined())
				yield* flow.fill(FIELD, "crash on launch")
				yield* waitForPatch(() => expect(parts("palette-row")).toHaveLength(1))
				flow.capture("10-keyword-search")
			}),
		{ pins: 1 },
	))

it("puts the page picked for the text first, and deletes it with ⌥⌘⌫", () =>
	runeFlow(
		(flow) =>
			Effect.gen(function* () {
				const { parts, highlighted, open, clickRow } = helpers(flow)
				const rows = () => parts("palette-row").map((row) => row.attrs.label ?? "")
				yield* open()
				yield* flow.fill(FIELD, "recipe")
				yield* waitForPatch(() => expect(rows().join(" ")).toContain("Bread recipe"))
				yield* clickRow("Bread recipe")
				yield* waitForPatch(() => expect(flow.browser.state().overlay).toBeNull())
				const opened = flow.browser.state().activeTabId
				if (opened !== null) flow.browser.run({ _tag: "CloseTab", id: opened })
				yield* open()
				yield* flow.fill(FIELD, "recipe")
				// Visited again, the page keeps the title the test engine gives it: its address.
				yield* waitForPatch(() => expect(highlighted()).toContain("bread.example"))
				flow.capture("11-learned-pick")
				const id = yield* flow.control(FIELD)
				expect(
					flow.overlay.doc.input({
						id,
						kind: "keydown",
						value: "Backspace",
						alt: true,
						meta: true,
					}),
				).toBe(true)
				yield* waitForPatch(() => expect(rows().join(" ")).not.toContain("bread.example"))
				flow.capture("12-deleted")
			}),
		{
			pins: 1,
			history: [
				{ url: "https://soup.example/", title: "Soup recipe", favicon: null, lastVisit: 9 },
				{ url: "https://bread.example/", title: "Bread recipe", favicon: null, lastVisit: 8 },
			],
		},
	))
