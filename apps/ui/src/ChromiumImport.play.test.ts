import { existsSync } from "node:fs"
import { join } from "node:path"
import { ChromiumBrowser, type ChromiumImport } from "@bark/protocol"
import { browserIconOf } from "./chromium-library.ts"
import { SHEET_EXIT_MS } from "./overlay-exit.ts"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { mountOverlay, runPlay } from "./test-play.ts"
import { testBrowser } from "./test-shell.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })

const show = (chromiumImport: ChromiumImport) => ({
	...testBrowser,
	overlay: { _tag: "ChromiumImport" } as const,
	chromiumImport,
})
const ready = show({
	_tag: "Ready",
	profiles: [
		{ id: "work", name: "Work", browser: "Chrome", bookmarks: 3, bookmarksProblem: null, history: true },
	],
})

it("ignores Enter while scanning and lets it dismiss an empty result", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			yield* shell.state(show({ _tag: "Scanning" }))
			yield* play.expect(Locator.text("Looking for your browsers…")).toExist()
			yield* play.press("Enter")
			expect(shell.sent).toEqual([])
			yield* shell.state(show({ _tag: "Ready", profiles: [] }))
			yield* play.expect(Locator.text("No other browser here")).toExist()
			yield* play.press("Enter")
			expect(shell.sent).toEqual([{ _tag: "CloseOverlay" }])
		}),
	))

it("blocks an empty import and sends the chosen history only once while waiting for progress", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			yield* shell.state(ready)
			yield* play.click(button(/^Bookmarks/))
			yield* play.click(button(/^History/))
			yield* play.expect(button("Nothing Picked")).toHaveAttribute("aria-disabled", "true")
			yield* play.press("Enter")
			expect(shell.sent).toEqual([])
			yield* play.click(button(/^History/))
			yield* play.click(button("Import History"))
			yield* play.expect(button("Importing…")).toHaveAttribute("aria-disabled", "true")
			yield* play.press("Enter")
			expect(shell.sent).toEqual([
				{
					_tag: "ImportFromChromium",
					selection: { profileId: "work", bookmarks: false, history: true },
				},
			])
		}),
	))

it("updates browser import progress and hides it without requesting another import", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			yield* shell.state(show({ _tag: "Importing", step: "Bookmarks" }))
			yield* play.expect(Locator.text("Pinning your bookmarks…")).toExist()
			yield* play.press("Enter")
			yield* shell.state(show({ _tag: "Importing", step: "History" }))
			yield* play.expect(Locator.text("Reading your history…")).toExist()
			yield* play.click(button("Hide"))
			expect(shell.sent).toEqual([{ _tag: "CloseOverlay" }])
		}),
	))

it("resets import choices on reopening before the old sheet finishes closing", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			yield* shell.state(ready)
			yield* play.click(button(/^History/))
			yield* play.expect(button("Import 3 Bookmarks")).toExist()
			yield* play.click(button("Not Now"))
			yield* shell.state(testBrowser)
			yield* shell.state(ready)
			yield* TestClock.adjust(SHEET_EXIT_MS)
			yield* play.click(button("Import 3 Bookmarks & History"))
			expect(shell.sent).toEqual([
				{ _tag: "CloseOverlay" },
				{
					_tag: "ImportFromChromium",
					selection: { profileId: "work", bookmarks: true, history: true },
				},
			])
		}),
	))

it("shows each browser to import from by its logo", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			const profile = { name: "Work", bookmarks: 3, bookmarksProblem: null, history: true }
			yield* shell.state(
				show({
					_tag: "Ready",
					profiles: ChromiumBrowser.literals.map((browser) => ({
						...profile,
						id: browser,
						browser,
					})),
				}),
			)
			for (const browser of ChromiumBrowser.literals) {
				const src = browserIconOf(browser)
				const card = HtmlLocator.role("radio", { name: new RegExp(`^${browser}`) })
				yield* play.expect(Locator.inside(card, Locator.attr("src", src))).toExist()
				// A browser added without its picture would show an empty tile.
				expect(existsSync(join(import.meta.dirname, "../public", src)), src).toBe(true)
			}
		}),
	))
