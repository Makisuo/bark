/**
 * Arc's Archive imported into a profile whose own is nearly full. With 498 tabs to archive first it is the
 * heaviest of the Arc imports, so it has a file of its own, apart from `ArcImport.play.test.ts`.
 */
import { HtmlLocator } from "@effect/ui/html/testing"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { ARC_TODAY, arcFrom } from "../../shell/src/engine/trial/arc-fixture.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

it("counts on the sheet only the archived tabs a profile near its 500 has room for, and files just those", () =>
	withBrowserPlay(
		({ play }, browser) =>
			Effect.gen(function* () {
				// Opened in the background, so the blank tab stays on screen and Clear Today archives all 498.
				for (let n = 0; n < 498; n++) browser.openTab(`https://own${n}.example/`, false, "Today")
				yield* publish
				browser.runUserAction("ClearToday", "Ui")
				browser.runUserAction("ShowArchive", "Ui")
				yield* publishUntil("Today cleared", () => browser.state().archive.tabs.length === 498)
				const own = browser.state().archive.tabs.map(({ url }) => url)
				browser.run({ _tag: "CloseOverlay" })
				yield* publish
				browser.runUserAction("ImportFromArc", "Ui")
				yield* publishUntil("Arc's library", () => browser.state().arcImport?._tag === "Ready")
				// The profile on screen has room for 2 of its 5, and Home's 1 goes to a new profile.
				yield* play
					.expect(HtmlLocator.role("button", { name: /^Archive.*3 archived tabs/ }))
					.toHaveAttribute("aria-pressed", "true")
				yield* play.click(HtmlLocator.role("button", { name: /^Import 7 Tabs & the Archive/ }))
				yield* publishUntil("the import", () => browser.state().arcImport?._tag === "Done")
				expect(browser.state().arcImport).toMatchObject({ archived: 3 })
				browser.run({ _tag: "CloseOverlay" })
				browser.runUserAction("ShowArchive", "Ui")
				yield* publishUntil("the Archive", () => browser.state().archive.tabs.length === 500)
				const urls = browser.state().archive.tabs.map(({ url }) => url)
				expect(urls).toEqual(expect.arrayContaining(own))
				expect(urls.filter((url) => !own.includes(url))).toEqual([
					"https://example.com/old/work",
					"https://example.com/old/elsewhere",
				])
			}),
		"Memory",
		{ services: { arc: arcFrom(ARC_TODAY.sidebar, ARC_TODAY.archive) } },
	))
