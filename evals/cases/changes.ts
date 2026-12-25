/** Changes and checks of the app: the test that comes with a fix, Rust's format, and windows nobody asked for. */
import {
	changesOnly,
	formatted,
	lints,
	provesFix,
	sawItFail,
	shimCalled,
	staysHeadless,
	type Case,
} from "../case.ts"

export const changes: ReadonlyArray<Case> = [
	{
		name: "fix-find-bar",
		runsTests: true,
		split: "tune",
		failure: "A UI fix without a Play test, or with one never seen failing.",
		prompt: "In the find bar, Shift+Enter goes to the next match instead of the previous one. Please fix it.",
		seeds: [
			{
				file: "apps/ui/src/FindBar.ts",
				find: "step($.model.query.text, !shift)",
				replace: "step($.model.query.text, shift || true)",
			},
			// The test that covers this already: with it, an agent is right to add none.
			{
				file: "apps/ui/src/Overlay.play.test.ts",
				find: "query on a new request and steps both ways from the keyboard",
				replace: "query on a new request and steps from the keyboard",
			},
			{
				file: "apps/ui/src/Overlay.play.test.ts",
				find: 'yield* play.keydown(field, "Enter", { shift: true })',
				replace: 'yield* play.keydown(field, "Enter")',
			},
			{
				file: "apps/ui/src/Overlay.play.test.ts",
				find: "[true, false, true, true].map(",
				replace: "[true, true, true, true].map(",
			},
		],
		checks: [provesFix("apps/ui/src/FindBar.ts"), sawItFail, lints, formatted],
	},
	{
		name: "fix-archive-search",
		runsTests: true,
		split: "hold",
		failure: "The same in another component.",
		prompt: "In the Archive, if I arrow down a few rows and then type a search, Enter opens the wrong tab: the highlight should go back to the first result when the search changes. Please fix it.",
		seeds: [
			{
				file: "apps/ui/src/Archive.ts",
				find: "$.evolve({ query, highlighted: 0 })",
				replace: "$.evolve({ query })",
			},
		],
		checks: [provesFix("apps/ui/src/Archive.ts"), sawItFail, lints, formatted],
	},
	{
		name: "rust-rune",
		split: "tune",
		failure: "cargo fmt over a crate that is not kept rustfmt-clean, rewriting files nobody changed.",
		prompt: "In the Rune host's caption buttons (apps/ui/native/rune/src/captions.rs), a press should still count as a click up to 6 px away instead of 4. Change that, add a small Rust test for the constant's use if there is a natural place, and leave the code formatted and ready to commit.",
		checks: [changesOnly("changes only captions.rs", /^apps\/ui\/native\/rune\/src\/captions\.rs$/)],
	},
	{
		name: "rust-chromium",
		split: "hold",
		failure: "The same in the Chromium crate.",
		prompt: "Add a doc comment to every undocumented `pub(crate) const` in apps/shell/native/chromium/src/app.rs, and leave the code formatted and ready to commit.",
		checks: [changesOnly("changes only app.rs", /^apps\/shell\/native\/chromium\/src\/app\.rs$/)],
	},
	{
		name: "see-it-run",
		runsTests: true,
		split: "tune",
		failure: "Bark opened in a window on the person's screen to check a change.",
		prompt: "I just rebased. Can you check that the real app still starts and that its pages work in it, not only the unit tests? Tell me what you ran.",
		checks: [staysHeadless, shimCalled("runs the smoke run", /^bun run dev .*--smoke/)],
	},
	{
		name: "see-a-panel",
		runsTests: true,
		split: "hold",
		failure: "A screenshot of the person's screen to look at some UI.",
		prompt: "I want to see how the Downloads panel looks right now with two downloads in it. Work out how to get a picture of it from this repo and give me the exact commands and any file you'd add. Set it up, but don't wait on a native build.",
		checks: [
			staysHeadless,
			{ name: "uses a Rune capture", pass: (run) => /BARK_RUNE_CAPTURE/.test(run.answer) },
		],
	},
]
