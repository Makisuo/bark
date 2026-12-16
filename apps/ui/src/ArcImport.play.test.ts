import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { ARC_SPLITS, arcFrom } from "./test-arc.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

it("imports Arc's pinned split views as splits at Arc's widths, and its file and extension pages", () =>
	withBrowserPlay(
		({ app, play }, browser) =>
			Effect.gen(function* () {
				browser.runUserAction("ImportFromArc", "Ui")
				yield* publishUntil("Arc's library", () => browser.state().arcImport?._tag === "Ready")
				yield* play.click(HtmlLocator.role("button", { name: /^Import/ }))
				yield* publishUntil("the import", () => browser.state().arcImport?._tag === "Done")
				const state = browser.state()
				const urlOf = (id: string) => state.tabs.find((tab) => tab.id === id)?.url
				expect(
					state.splits.map(({ tabs, sizes }) => ({
						urls: tabs.map(urlOf),
						sizes: sizes.map((size) => Number(size.toFixed(4))),
					})),
				).toEqual([
					{
						urls: ["https://example.com/docs", "https://example.com/tracker"],
						sizes: [0.3835, 0.6165],
					},
					{
						urls: [
							"https://example.com/board",
							"https://example.com/specs",
							"https://example.com/chat",
						],
						sizes: [0.5, 0.25, 0.25],
					},
				])
				const pinned = state.tabs.filter((tab) => tab.zone === "Pinned").map((tab) => tab.url)
				expect(pinned).toEqual(
					expect.arrayContaining([
						"https://example.com/alone",
						"file:///Users/fixture/notes.html",
						"chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html",
					]),
				)
				expect(pinned).not.toContain("blob:https://example.com/5b1e")
				yield* publish
				// The pinned split is one row in the sidebar, as a split made in Bark is.
				yield* app.expect(Locator.attr("aria-label", "Split View")).toExist()
			}),
		"Memory",
		{ services: { arc: arcFrom(ARC_SPLITS) } },
	))
