import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
import { TestHost } from "@effect/ui/testing"
import { Effect } from "effect"
import { runPlay } from "./test-play.ts"
import { expect, it } from "vitest"
import { App } from "./App.ts"
import { TestShell } from "./test-shell.ts"
import { sidebar, selected } from "./rune/fixture.ts"

it("refreshes a pinned tab's accessible actions after a rename and a reset with the same page title", () =>
	runPlay(
		Effect.gen(function* () {
			const shell = yield* TestShell
			const play = yield* HtmlPlay.make(App, {})
			const state = sidebar(2)
			const tab = state.tabs[0]!
			// The open Pinned tab's button closes it and keeps it pinned.
			const close = (name: string) =>
				HtmlLocator.role("button", { name: "Close " + name + " and Keep It Pinned" })
			let previous = ""
			for (const name of ["Quarterly review ".repeat(8).trim(), "界", null]) {
				yield* shell.state(
					selected(
						{ ...state, tabs: [{ ...tab, zone: "Pinned", name }, ...state.tabs.slice(1)] },
						tab.id,
					),
				)
				yield* TestHost.settle
				yield* play.expect(close(name ?? tab.title)).toExist()
				if (previous) yield* play.expect(close(previous)).toBeAbsent()
				previous = name ?? tab.title
			}
			yield* play.click(close(tab.title))
			expect(shell.sent.at(-1)).toMatchObject({ id: tab.id })
		}),
	))

it("draws the New Tab row as the open one while ⌘T's bar is open, and gives the tab back after", () =>
	runPlay(
		Effect.gen(function* () {
			const shell = yield* TestShell
			const play = yield* HtmlPlay.make(App, {})
			const state = sidebar(2)
			const open = HtmlLocator.role("button", { name: state.tabs[0]!.title })
			const newTab = HtmlLocator.role("button", { name: "New Tab" })
			yield* shell.state(state)
			yield* TestHost.settle
			yield* play.expect(open).toHaveAttribute("aria-current", "page")
			yield* play.expect(newTab).toHaveAttribute("class", "new-tab")
			yield* shell.state({ ...state, overlay: { _tag: "Palette", mode: "NewTab" } })
			yield* TestHost.settle
			yield* play.expect(newTab).toHaveAttribute("class", "new-tab opening")
			// Its page is still the one on screen, so a screen reader still hears it as current.
			yield* play.expect(open).toHaveAttribute("aria-current", "page")
			// Another tab comes on screen under the bar: it alone is current.
			const other = HtmlLocator.role("button", { name: state.tabs[1]!.title })
			yield* shell.state({ ...selected(state, "1"), overlay: { _tag: "Palette", mode: "NewTab" } })
			yield* TestHost.settle
			yield* play.expect(other).toHaveAttribute("aria-current", "page")
			yield* play.expect(open).toHaveAttribute("aria-current", false)
			yield* shell.state(state)
			yield* TestHost.settle
			yield* play.expect(open).toHaveAttribute("aria-current", "page")
		}),
	))
