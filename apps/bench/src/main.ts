#!/usr/bin/env bun
/**
 * `bun run bench`: builds Bark, then runs the benchmarks against it, each in a fresh profile, and prints
 * whether each phase held 120 fps.
 *
 *     bun run bench                          every scenario
 *     bun run bench tab-switching            one
 *     bun run bench --out after.json --baseline before.json
 */
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Console, Effect, FileSystem, Layer, Option, Schema } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as Socket from "effect/socket/Socket"
import { join } from "node:path"
import { BenchError, SHELL_DIR } from "./bark.ts"
import { formatScenario, passes, SavedRun } from "./report.ts"
import { runScenario, type ScenarioResult, SCENARIOS } from "./scenarios.ts"
import { TestSite } from "./site.ts"

const SavedRunJson = Schema.fromJsonString(SavedRun)
const UI_DIR = join(SHELL_DIR, "../ui")

/** Builds the UI and the shell, so a run measures the code as it is now. */
const build = Effect.gen(function* () {
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	for (const [cwd, args] of [
		[UI_DIR, ["x", "vite", "build", "--logLevel", "error"]],
		[SHELL_DIR, ["run", "build"]],
	] as const) {
		const exit = yield* spawner.exitCode(ChildProcess.make("bun", [...args], { cwd, stdout: "ignore" }))
		if (exit !== 0) return yield* new BenchError({ message: `Building ${cwd} failed` })
	}
})

const commit = Effect.gen(function* () {
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	const head = yield* spawner.string(ChildProcess.make("git", ["rev-parse", "--short", "HEAD"]))
	const dirty = yield* spawner.string(ChildProcess.make("git", ["status", "--porcelain"]))
	return `${head.trim()}${dirty.trim() === "" ? "" : "+changes"}`
}).pipe(Effect.orElseSucceed(() => "unknown"))

/**
 * Whether the Mac's screen is locked. Nothing reaches the display then: Chromium keeps drawing (the window
 * is not let go as covered), but at a pace of its own, and a page's first frame on screen can wait a second.
 */
const screenLocked = Effect.gen(function* () {
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
	const root = yield* spawner.string(ChildProcess.make("ioreg", ["-n", "Root", "-d1"]))
	return root.includes('"CGSSessionScreenIsLocked"=Yes')
}).pipe(Effect.orElseSucceed(() => false))

const bench = Command.make(
	"bench",
	{
		scenarios: Argument.Literals(
			"scenario",
			SCENARIOS.map((scenario) => scenario.name),
		).pipe(Argument.variadic()),
		out: Flag.String("out").pipe(
			Flag.withDescription("Save the results to this JSON file"),
			Flag.optional,
		),
		baseline: Flag.String("baseline").pipe(
			Flag.withDescription("Compare with results saved by --out"),
			Flag.optional,
		),
		profile: Flag.String("profile").pipe(
			Flag.withDescription(
				"Save CPU profiles of the UI and the main process for each phase to this directory (slows the run)",
			),
			Flag.optional,
		),
		trace: Flag.String("trace").pipe(
			Flag.withDescription(
				"Save a Chromium trace of each phase to this directory, for Perfetto (slows the run)",
			),
			Flag.optional,
		),
		noBuild: Flag.Boolean("no-build").pipe(
			Flag.withDescription("Run the build already in apps/shell/dist and apps/ui/dist"),
			Flag.withDefault(false),
		),
	},
	({ scenarios, out, baseline, profile, trace, noBuild }) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const before = yield* Option.match(baseline, {
				onNone: () => Effect.undefined,
				onSome: (file) =>
					fs.readFileString(file).pipe(Effect.flatMap(Schema.decodeUnknownEffect(SavedRunJson))),
			})
			for (const dir of [profile, trace])
				if (Option.isSome(dir)) yield* fs.makeDirectory(dir.value, { recursive: true })
			if (!noBuild) {
				yield* Console.log("Building Bark…")
				yield* build
			}
			if (yield* screenLocked)
				yield* Console.log(
					"The screen is locked: frames are drawn at Chromium's own pace, not the display's, and pages wait to be drawn. Unlock it for numbers to trust.",
				)
			const chosen = SCENARIOS.filter(
				(scenario) => scenarios.length === 0 || scenarios.includes(scenario.name),
			)
			const results: Array<ScenarioResult> = []
			for (const scenario of chosen) {
				const result = yield* runScenario(
					scenario,
					Option.getOrUndefined(profile),
					Option.getOrUndefined(trace),
				)
				results.push(result)
				yield* Console.log(
					`\n${formatScenario(
						result,
						before?.results.find((each) => each.name === result.name),
					)}`,
				)
			}
			const failed = results.flatMap((result) => result.phases.filter((phase) => !passes(phase)))
			yield* Console.log(
				failed.length === 0
					? "\nEvery phase held 120 fps."
					: `\n${failed.length} phase${failed.length === 1 ? "" : "s"} dropped frames or stalled the main process.`,
			)
			if (Option.isSome(out)) {
				const saved = yield* Schema.encodeEffect(SavedRunJson)({
					date: new Date().toISOString(),
					commit: yield* commit,
					results,
				})
				yield* fs.writeFileString(out.value, saved)
				yield* Console.log(`Saved to ${out.value}`)
			}
		}),
).pipe(Command.withDescription("Benchmark Bark: tab switching, many tabs and profile switching at 120 fps"))

Command.run(bench, { version: "0.0.0" }).pipe(
	Effect.provide(
		TestSite.layer.pipe(
			Layer.provideMerge(
				Layer.mergeAll(
					NodeServices.layer,
					NodeHttpClient.layerFetch,
					Socket.layerWebSocketConstructorGlobal,
				),
			),
		),
	),
	NodeRuntime.runMain,
)
