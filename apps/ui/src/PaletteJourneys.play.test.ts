/**
 * The command bar against the real shell: what a pick teaches it, kept in the profile's `palette.json`,
 * and ⌥⌘⌫ deleting a visited page while the palette stays open.
 */
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { PALETTE_EXIT_MS } from "./overlay-exit.ts"
import { publish, withBrowserPlay } from "./test-browser-play.ts"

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
