import { type BrowserState, LittleArcId, type Profile, ProfileId } from "@bark/protocol"
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { LittleMoveMenu } from "./LittleMoveMenu.ts"
import { runPlay } from "./test-play.ts"
import { TestShell, testBrowser } from "./test-shell.ts"

const id = LittleArcId.make("little")
const personal: Profile = testBrowser.profiles[0]!
const profile = (name: string, isPrivate = false): Profile => ({
	...personal,
	id: ProfileId.make(name.toLowerCase()),
	name,
	private: isPrivate,
})
const work = profile("Work")
const workshop = profile("Workshop")
const browser: BrowserState = {
	...testBrowser,
	profiles: [personal, workshop, profile("Private", true), work],
	littleArcs: [
		{
			id,
			title: "Article",
			// The Little Arc's own profile, which the menu lists first.
			profile: work.id,
			url: "https://example.org/article",
			favicon: null,
			loading: false,
			canGoBack: false,
			canGoForward: false,
			toast: null,
			move: { search: "" },
		},
	],
}
const rows = HtmlLocator.role("menuitem")

it("lists the Little Arc's own profile first, then the rest but Private, and narrows them as typed", () =>
	runPlay(
		Effect.gen(function* () {
			const shell = yield* TestShell
			const play = yield* HtmlPlay.make(LittleMoveMenu, { id })
			yield* shell.state(browser)
			yield* play.expect(rows).toHaveCount(3)
			// Each row reads as its tile's letter, then its name.
			const text = play.root.text()
			const at = ["WWork", "PPersonal", "WWorkshop"].map((row) => text.indexOf(row))
			expect(at).toEqual([...at].sort((a, b) => a - b))
			expect(at).not.toContain(-1)
			yield* play.expect(Locator.text("Private")).toBeAbsent()
			const search = HtmlLocator.role("textbox", { name: "Search Spaces" })
			yield* play.type(search, "shop")
			yield* play.expect(rows).toHaveCount(1)
			yield* play.expect(HtmlLocator.role("menuitem", { name: "Workshop" })).toExist()
			yield* play.type(search, "nothing")
			yield* play.expect(rows).toHaveCount(0)
			yield* play.expect(Locator.text("No results")).toExist()
			expect(shell.sent.at(-1)).toEqual({ _tag: "SearchLittleArcMove", id, search: "nothing" })
		}),
	))

it("moves the page to the highlighted profile on Enter or a click, and closes on Escape", () =>
	runPlay(
		Effect.gen(function* () {
			const shell = yield* TestShell
			const play = yield* HtmlPlay.make(LittleMoveMenu, { id })
			yield* shell.state(browser)
			const search = HtmlLocator.role("textbox", { name: "Search Spaces" })
			yield* play.expect(rows).toHaveCount(3)
			// Down from the first row, and round from the last to the first.
			yield* play.keydown(search, "ArrowDown")
			yield* play.keydown(search, "Enter")
			yield* play.keydown(search, "ArrowUp")
			yield* play.keydown(search, "ArrowUp")
			yield* play.keydown(search, "Enter")
			yield* play.click(HtmlLocator.role("menuitem", { name: "Work" }))
			yield* play.keydown(search, "Escape")
			expect(shell.sent).toEqual([
				{ _tag: "MoveLittleArc", id, profile: personal.id },
				{ _tag: "MoveLittleArc", id, profile: workshop.id },
				{ _tag: "MoveLittleArc", id, profile: work.id },
				{ _tag: "ShowLittleArcMove", id, shown: false },
			])
		}),
	))
