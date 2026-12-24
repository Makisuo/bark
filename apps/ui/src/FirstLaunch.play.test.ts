import { HtmlLocator } from "@effect/ui/html/testing"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import { Chromium } from "../../shell/src/chromium-import.ts"
import { INTRO_BEATS } from "./introBeats.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const bookmark = {
	title: "Design notes",
	url: "https://notes.example/",
	favicon: null,
	folders: [{ id: "chrome", name: "Imported from Chrome" }],
}
const chromium = Layer.succeed(Chromium, {
	scan: Effect.succeed({
		_tag: "Ready",
		profiles: [
			{
				id: "work",
				browser: "Chrome",
				name: "Work",
				bookmarks: 1,
				bookmarksProblem: null,
				icon: null,
				history: true,
			},
		],
	} as const),
	readBookmarks: (id) => Effect.succeed(id === "work" ? [bookmark] : []),
	readHistory: () => Effect.die(new Error("History was unchecked")),
	readSiteSearches: () => Effect.die(new Error("History was unchecked")),
})

it("imports only the chosen bookmarks on first launch and opens the sidebar with the chosen theme", () =>
	withBrowserPlay(
		({ app, play }, browser) =>
			Effect.gen(function* () {
				yield* play.press("Escape")
				yield* publishUntil(
					"the Chrome profile",
					() => browser.state().chromiumImport?._tag === "Ready",
				)
				yield* play.click(button(/Get Started/))
				yield* TestClock.adjust(170)
				yield* publish
				const history = button(/^History/)
				yield* play.click(history)
				yield* play.expect(history).toHaveAttribute("aria-pressed", "false")
				yield* play.click(button(/^Import 1 Bookmark/))
				yield* publishUntil("the imported pin", () => browser.state().chromiumImport?._tag === "Done")
				expect(browser.state().chromiumImport).toMatchObject({ pinned: 1, history: 0, problems: [] })
				yield* play.click(button(/Continue/))
				yield* TestClock.adjust(170)
				yield* play.click(button("Graphite"))
				yield* publish
				yield* play.expect(button("Graphite")).toHaveAttribute("aria-pressed", "true")
				yield* play.click(button(/Start Browsing/))
				yield* TestClock.adjust(520)
				yield* publish
				yield* TestClock.adjust((INTRO_BEATS.revealLength + 0.05) * 1000)
				yield* publish
				const state = browser.state()
				expect(state.overlay).toBeNull()
				expect(state.themeId).toBe(state.themes.find((t) => t.name === "Graphite")?.id)
				const folder = state.folders.find((f) => f.name === "Imported from Chrome")
				expect(folder).toBeDefined()
				expect(state.tabs.filter((t) => t.url === bookmark.url)).toMatchObject([
					{ zone: "Pinned", asleep: true, folder: folder?.id },
				])
				yield* app.expect(button("Imported from Chrome")).toExist()
				if (folder?.collapsed) {
					yield* app.click(button("Imported from Chrome"))
					yield* publish
				}
				yield* app.expect(button("Design notes")).toExist()
			}),
		"FirstLaunch",
		{
			services: { chromium },
			desktop: { isDefaultBrowser: Effect.succeed(true) },
			afterRestart: ({ app }, browser) =>
				Effect.gen(function* () {
					const state = browser.state()
					expect(state.overlay?._tag).not.toBe("Intro")
					expect(state.themeId).toBe(state.themes.find((t) => t.name === "Graphite")?.id)
					expect(state.tabs.filter((t) => t.url === bookmark.url)).toMatchObject([
						{ zone: "Pinned" },
					])
					yield* app.expect(button("Imported from Chrome")).toExist()
				}),
		},
	))
