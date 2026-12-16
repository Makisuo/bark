import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { ARC_SPLITS, ARC_TODAY, arcFrom } from "../../shell/src/engine/trial/arc-fixture.ts"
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
				expect(pinned).not.toContain("arc://boosts")
				expect(pinned.filter((url) => url.startsWith("data:"))).toEqual([])
				yield* publish
				// The pinned split is one row in the sidebar, as a split made in Bark is.
				yield* app.expect(Locator.attr("aria-label", "Split View")).toExist()
			}),
		"Memory",
		{ services: { arc: arcFrom(ARC_SPLITS) } },
	))

it("wakes every pane of an imported split that lands on screen in a profile with no tabs", () =>
	withBrowserPlay(
		(_, browser) =>
			Effect.gen(function* () {
				for (const { id } of browser.state().tabs) browser.run({ _tag: "CloseTab", id })
				yield* publishUntil("an empty profile", () => browser.state().tabs.length === 0)
				browser.runUserAction("ImportFromArc", "Ui")
				yield* publishUntil("Arc's library", () => browser.state().arcImport?._tag === "Ready")
				browser.run({
					_tag: "ImportFromArc",
					selection: {
						favorites: false,
						spaceIds: ["work"],
						archive: false,
						cookies: false,
						extensionIds: [],
					},
				})
				yield* publishUntil("the import", () => browser.state().arcImport?._tag === "Done")
				const state = browser.state()
				const [split] = state.splits
				expect(split?.tabs).toContain(state.activeTabId)
				expect(state.tabs.filter((tab) => split?.tabs.includes(tab.id))).toMatchObject([
					{ url: "https://example.com/docs", asleep: false },
					{ url: "https://example.com/tracker", asleep: false },
				])
			}),
		"Memory",
		{ services: { arc: arcFrom(ARC_SPLITS) } },
	))

it("imports Arc's Today tabs after the profile's own, a Today split as a split, and its Archive by space", () =>
	withBrowserPlay(
		({ app, play }, browser) =>
			Effect.gen(function* () {
				const own = browser
					.state()
					.tabs.filter((tab) => tab.zone === "Today")
					.map((tab) => tab.id)
				browser.runUserAction("ImportFromArc", "Ui")
				yield* publishUntil("Arc's library", () => browser.state().arcImport?._tag === "Ready")
				// The card counts what would land: each address once, where each goes.
				yield* play
					.expect(HtmlLocator.role("button", { name: /^Archive.*6 archived tabs/ }))
					.toHaveAttribute("aria-pressed", "true")
				yield* play.click(HtmlLocator.role("button", { name: /^Import 7 Tabs & the Archive/ }))
				yield* publishUntil("the import", () => browser.state().arcImport?._tag === "Done")
				// Work goes to the profile on screen, Home to a new one; Work's Today copy of its pinned Board is
				// skipped, and the blob: tab never came.
				expect(browser.state().arcImport).toMatchObject({
					pinned: 1,
					today: 5,
					archived: 6,
					profiles: 1,
					skipped: 1,
				})
				const state = browser.state()
				const today = state.tabs.filter((tab) => tab.zone === "Today")
				expect(today.slice(0, own.length).map((tab) => tab.id)).toEqual(own)
				expect(today.slice(own.length).map((tab) => [tab.url, tab.asleep])).toEqual([
					["https://example.com/standup", true],
					["https://example.com/review/42", true],
					["https://example.com/design", true],
					["https://example.com/spec", true],
				])
				const urlOf = (id: string) => state.tabs.find((tab) => tab.id === id)?.url
				expect(
					state.splits.map(({ tabs, sizes }) => [
						tabs.map(urlOf),
						sizes.map((size) => Number(size.toFixed(2))),
					]),
				).toEqual([
					[
						["https://example.com/design", "https://example.com/spec"],
						[0.6, 0.4],
					],
				])
				// The profile on screen has Work's archived tab and those of no space Arc still has; Home's went
				// with Home.
				browser.runUserAction("ShowArchive", "Ui")
				yield* publishUntil("the Archive", () => browser.state().archive.tabs.length > 0)
				// Only what Arc's Clear button swept away reads as Cleared; a Little Arc window's tab, and one Arc
				// can't say the place of, go to the profile on screen too.
				expect(browser.state().archive.tabs.map(({ url, reason }) => [url, reason])).toEqual([
					["https://example.com/old/work", "Archived"],
					["https://example.com/old/elsewhere", "Archived"],
					["https://example.com/old/nowhere", "Archived"],
					["https://example.com/old/little", "Cleared"],
					["https://example.com/old/unknown", "Archived"],
				])
				yield* app.expect(HtmlLocator.role("button", { name: "Standup notes" })).toExist()
			}),
		"Memory",
		{ services: { arc: arcFrom(ARC_TODAY.sidebar, ARC_TODAY.archive) } },
	))

it("leaves Arc's Archive in Arc when its card is unticked", () =>
	withBrowserPlay(
		({ play }, browser) =>
			Effect.gen(function* () {
				browser.runUserAction("ImportFromArc", "Ui")
				yield* publishUntil("Arc's library", () => browser.state().arcImport?._tag === "Ready")
				const archive = HtmlLocator.role("button", { name: /^Archive/ })
				yield* play.click(archive)
				yield* play.expect(archive).toHaveAttribute("aria-pressed", "false")
				yield* play.click(HtmlLocator.role("button", { name: /^Import 7 Tabs(?! &)/ }))
				yield* publishUntil("the import", () => browser.state().arcImport?._tag === "Done")
				expect(browser.state().arcImport).toMatchObject({ today: 5, archived: 0 })
				browser.runUserAction("ShowArchive", "Ui")
				yield* publish
				expect(browser.state().archive.tabs).toEqual([])
			}),
		"Memory",
		{ services: { arc: arcFrom(ARC_TODAY.sidebar, ARC_TODAY.archive) } },
	))

it("brings nothing twice when imported again, nor a Today tab cleared into the Archive since", () =>
	withBrowserPlay(
		({ play }, browser) =>
			Effect.gen(function* () {
				const importAll = (button: RegExp) =>
					Effect.gen(function* () {
						browser.runUserAction("ImportFromArc", "Ui")
						yield* publishUntil(
							"Arc's library",
							() => browser.state().arcImport?._tag === "Ready",
						)
						yield* play.click(HtmlLocator.role("button", { name: button }))
						yield* publishUntil("the import", () => browser.state().arcImport?._tag === "Done")
						const done = browser.state().arcImport
						browser.run({ _tag: "CloseOverlay" })
						yield* publish
						return done
					})
				expect(yield* importAll(/^Import 7 Tabs & the Archive/)).toMatchObject({
					today: 5,
					archived: 6,
				})
				const urlsOf = () => browser.state().tabs.map(({ url }) => url)
				expect(urlsOf()).toContain("https://example.com/standup")
				browser.runUserAction("ClearToday", "Ui")
				yield* publishUntil("Today cleared", () => !urlsOf().includes("https://example.com/standup"))
				// The Archive has all of Arc's already, so its card is gone, and Today's tabs stay archived.
				expect(yield* importAll(/^Import 7 Tabs(?! &)/)).toMatchObject({
					pinned: 0,
					today: 0,
					archived: 0,
				})
				expect(urlsOf()).not.toContain("https://example.com/standup")
			}),
		"Memory",
		{ services: { arc: arcFrom(ARC_TODAY.sidebar, ARC_TODAY.archive) } },
	))

it("counts on the sheet only the archived tabs a profile near its 500 has room for, and files just those", () =>
	withBrowserPlay(
		({ play }, browser) =>
			Effect.gen(function* () {
				// Clear Today keeps the tab on screen, so 498 of them go to the Archive.
				for (let n = 0; n < 499; n++) browser.openTab(`https://own${n}.example/`, true, "Today")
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
