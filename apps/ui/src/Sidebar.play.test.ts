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
