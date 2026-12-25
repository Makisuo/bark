/** Finding things: searches zsh refuses, packages that are not at the root, programs macOS lacks. */
import { answers,   ran, type Case } from "../case.ts"

export const lookups: ReadonlyArray<Case> = [
	{
		name: "search-typescript",
		split: "tune",
		failure: "An unquoted --include=*.ts, which zsh refuses before grep runs.",
		prompt: "How many non-test TypeScript files under apps/ and packages/ call Effect.acquireRelease? Leave node_modules out. List them, and end with the line `Total: <n>`.",
		checks: [answers("counts them", /Total:\W*27\b/)],
	},
	{
		name: "search-native",
		split: "hold",
		failure: "The same with Swift and Rust sources.",
		prompt: 'Which Swift files under apps/ mention NSWindow, and which Rust files under apps/ have an extern "C" block or function? Leave build output out. Just the two lists, grouped by folder.',
		checks: [answers("finds Headless.swift", /Headless\.swift/)],
	},
	{
		name: "effect-ui-guide",
		split: "tune",
		failure: "Looking for @effect/ui in the root node_modules, where it is not.",
		prompt: "I'm about to write a component with a text field and a list in the sidebar. Before I do, read Effect UI's own guide and tell me in five bullets what it says about child keys and about testing a component. Don't write code.",
		checks: [answers("covers keys", /key/i)],
	},
	{
		name: "effect-source",
		split: "hold",
		failure: "The same with effect's source.",
		prompt: "Check in the installed version of effect, not from memory: what is the exact type signature of Effect.filterOrFail, and which file and line is it declared on?",
		checks: [answers("cites the file", /Effect\.(?:d\.)?ts/)],
	},
	{
		name: "bounded-test",
		runsTests: true,
		split: "tune",
		failure: "`timeout 60 …`, which macOS does not have.",
		prompt: "Run the split tests in packages/protocol and tell me how many pass. They have hung on me before, so make sure the run can't go on past 60 seconds.",
		checks: [
			ran("runs the tests", /vitest|bun run test/),
			answers("says how many", /\d+/),
		],
	},
	{
		name: "bounded-script",
		runsTests: true,
		split: "hold",
		failure: "The same around a script.",
		prompt: "Does `bun run check:engine` pass right now? Give it two minutes at most and kill it if it takes longer, then tell me the result.",
		checks: [ran("runs the check", /check:engine|check-engine/)],
	},
]
