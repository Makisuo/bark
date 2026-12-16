/**
 * The command bar against the real shell: what a pick teaches it, kept in the profile's `palette.json`,
 * and ⌥⌘⌫ deleting a visited page while the palette stays open.
 */
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import type { SearchEngine } from "@bark/protocol"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { SearchSuggest } from "../../shell/src/search-suggest.ts"
import { PALETTE_EXIT_MS } from "./overlay-exit.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

const address = HtmlLocator.role("combobox", { name: "Search or enter URL" })
const result = (site: string) => HtmlLocator.role("option", { name: new RegExp(site) })
const highlighted = (site: string) =>
	Locator.inside(Locator.attr("aria-selected", "true"), Locator.text(`${site}.example`))

it("ranks the page picked for a text first after a restart, and ⌥⌘⌫ deletes it with the palette open", () =>
	withBrowserPlay(
		({ play }, browser) =>
			Effect.gen(function* () {
				for (const site of ["soup-recipe", "bread-recipe"]) {
					const id = browser.openTab(`https://${site}.example/`, true, "Today")
					yield* publish
					browser.run({ _tag: "CloseTab", id })
					yield* publish
				}
				browser.runUserAction("NewTab", "Ui")
				yield* publish
				yield* play.type(address, "recipe")
				yield* play.expect(result("soup-recipe")).toExist()
				yield* play.click(result("bread-recipe"))
				yield* publish
				yield* TestClock.adjust(PALETTE_EXIT_MS)
				expect(browser.state().overlay).toBeNull()
				// It opened in a tab, which the active tab's page leaves out of the list: closed, it is back.
				const opened = browser.state().activeTabId
				if (opened !== null) browser.run({ _tag: "CloseTab", id: opened })
				yield* publish
			}),
		"Memory",
		{
			afterRestart: ({ play }, browser) =>
				Effect.gen(function* () {
					browser.runUserAction("NewTab", "Ui")
					yield* publish
					yield* play.type(address, "recipe")
					// Learned: the page picked for "recipe" comes first, so Enter opens it.
					yield* play.expect(highlighted("bread-recipe")).toExist()
					yield* play.keydown(address, "Backspace", { alt: true, meta: true })
					yield* publish
					expect(browser.state().overlay?._tag).toBe("Palette")
					yield* play.expect(result("bread-recipe")).toBeAbsent()
					yield* play.expect(result("soup-recipe")).toExist()
					yield* play.expect(address).toHaveValue("recipe")
				}),
		},
	))

/** The texts the shell asked the engine about, answering `amazon.com` for each. */
const recordingSuggest = () => {
	const asked: Array<string> = []
	const layer = Layer.succeed(SearchSuggest, {
		suggest: (_engine: SearchEngine, text: string) =>
			Effect.sync(() => {
				asked.push(text)
				return ["amazon.com"]
			}),
	})
	return { asked, layer }
}

it("asks the engine once typing settles, and never from the Private profile", () => {
	const { asked, layer } = recordingSuggest()
	return withBrowserPlay(
		(_, browser) =>
			Effect.gen(function* () {
				browser.run({ _tag: "SetSearchSuggestions", mode: "On" })
				browser.runUserAction("NewTab", "Ui")
				yield* publish
				// What the palette asks on each key, sent to the shell as the field changes.
				for (const text of ["a", "am", "ama", "amaz"]) {
					browser.run({ _tag: "SuggestSearches", text })
					yield* TestClock.adjust("50 millis")
				}
				expect(asked).toEqual([])
				yield* TestClock.adjust("200 millis")
				yield* publish
				expect(asked).toEqual(["amaz"])
				browser.run({ _tag: "CloseOverlay" })
				// A new Private profile opens on the palette.
				browser.runUserAction("NewPrivateProfile", "Ui")
				yield* publishUntil("the Private profile's palette", () => {
					const state = browser.state()
					return (
						state.profiles.find(({ id }) => id === state.activeProfileId)?.private === true &&
						state.overlay?._tag === "Palette"
					)
				})
				browser.run({ _tag: "SuggestSearches", text: "private words" })
				yield* TestClock.adjust("1 second")
				yield* publish
				expect(asked).toEqual(["amaz"])
			}),
		"Memory",
		{ services: { searchSuggest: layer } },
	)
})

it("drops an ask still waiting when the text turns private, is cleared, or the palette closes", () => {
	const { asked, layer } = recordingSuggest()
	return withBrowserPlay(
		(_, browser) =>
			Effect.gen(function* () {
				browser.run({ _tag: "SetSearchSuggestions", mode: "On" })
				browser.runUserAction("NewTab", "Ui")
				yield* publish
				// What the palette sends for a text it may not send on: an empty one.
				for (const [first, then] of [
					["4111 1111 111", ""],
					["intranet", ""],
					["secret project", ""],
				] as const) {
					browser.run({ _tag: "SuggestSearches", text: first })
					yield* TestClock.adjust("50 millis")
					browser.run({ _tag: "SuggestSearches", text: then })
					yield* TestClock.adjust("1 second")
					yield* publish
				}
				expect(asked).toEqual([])
				browser.run({ _tag: "SuggestSearches", text: "secret project" })
				yield* TestClock.adjust("50 millis")
				browser.run({ _tag: "CloseOverlay" })
				yield* TestClock.adjust("1 second")
				yield* publish
				expect(asked).toEqual([])
			}),
		"Memory",
		{ services: { searchSuggest: layer } },
	)
})
