/** Paired first-contentful-paint measurements and functional checks in an extension-free profile. */
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { ONE_PASSWORD_MOD, ShellCommand, type TabId } from "@bark/protocol"
import { Console, Effect, FileSystem, Layer, Option } from "effect"
import { Command, Flag } from "effect/cli"
import * as Socket from "effect/socket/Socket"
import { BenchError, launch } from "./bark.ts"
import { workloads } from "./mod-fixture.ts"
import { TestSite } from "./site.ts"
import { latencyStats } from "./stats.ts"

const measure = Effect.fn("Bench.mods")(function* (pairs: number) {
	const site = yield* TestSite
	const bark = yield* launch([{ name: "Mods", favorites: [], pinned: [site.modUrl(0, true)] }])
	const initial = yield* bark.state
	const profile = initial.activeProfileId
	const id = initial.tabs.find((tab) => tab.url === site.modUrl(0, true))?.id
	if (!id || initial.extensions.length || initial.mods.length)
		return yield* new BenchError({ message: "Expected the benchmark tab and an empty test profile" })
	yield* bark.send(ShellCommand.cases.SelectTab.make({ id }))
	yield* bark.loaded([site.modUrl(0, true)])
	for (const manifest of workloads) yield* bark.send(ShellCommand.cases.SaveMod.make({ profile, manifest }))
	yield* bark.until("the five mods", (s) => s.mods.length === workloads.length)
	const enable = (enabled: boolean) =>
		Effect.gen(function* () {
			for (const manifest of workloads)
				yield* bark.send(ShellCommand.cases.SetModEnabled.make({ profile, id: manifest.id, enabled }))
			yield* bark.until(
				"mod switches",
				(s) => s.mods.length === workloads.length && s.mods.every((m) => m.enabled === enabled),
			)
		})

	let run = 0
	const visit = Effect.fn("Bench.mods.visit")(function* (tab: TabId, matching: boolean) {
		const url = site.modUrl(++run, matching)
		const prefix = `mods-${run}-`
		const arrival = yield* bark.shown(url, "paint")
		const start = performance.now()
		yield* bark.send(ShellCommand.cases.NavigateTab.make({ id: tab, input: url }))
		const time = yield* arrival
		const state = yield* bark.until("fixture " + run, (s) =>
			s.tabs.some((t) => t.id === tab && t.url === url && t.title.startsWith(prefix)),
		)
		if (state.extensions.length)
			return yield* new BenchError({ message: "Unexpected Chrome extension during test" })
		const report = state.tabs.find((t) => t.id === tab)?.title.slice(prefix.length)
		if (!report || !/^[01]{5}-[01]$/.test(report))
			return yield* new BenchError({ message: `Invalid fixture result ${report}` })
		return {
			paintMs: time === null ? null : time - start,
			checks: report.slice(0, 5),
			adLoaded: report.endsWith("1"),
		}
	})

	// Warm both paths and check the same markup on an unrelated host.
	const outside = yield* visit(id, false)
	yield* visit(id, true)
	yield* enable(false)
	yield* visit(id, true)
	// Run each mod alone, so two mods cannot mask each other's failure.
	for (const [index, mod] of workloads.entries()) {
		for (const enabled of [true, false]) {
			yield* bark.send(ShellCommand.cases.SetModEnabled.make({ profile, id: mod.id, enabled }))
			yield* bark.until(
				mod.name,
				(s) => s.mods.find((m) => m.manifest.id === mod.id)?.enabled === enabled,
			)
			if (enabled) {
				const solo = yield* visit(id, true)
				if (solo.checks !== workloads.map((_, i) => Number(i === index)).join(""))
					return yield* new BenchError({ message: `${mod.name} alone produced ${solo.checks}` })
			}
		}
	}
	const rows: Array<{ enabled: boolean; paintMs: number | null; checks: string; adLoaded: boolean }> = []
	for (let i = 0; i < pairs; i++) {
		for (const enabled of i % 2 === 0 ? [false, true] : [true, false]) {
			yield* enable(enabled)
			// Keep the cost of switching mods on the previous document outside navigation timing.
			yield* Effect.sleep("100 millis")
			rows.push({ enabled, ...(yield* visit(id, true)) })
		}
	}
	const on = rows.filter((r) => r.enabled)
	const off = rows.filter((r) => !r.enabled)
	const timings = (samples: typeof rows) => latencyStats(samples.map((r) => r.paintMs))
	const checks = workloads.map((work, index) => ({
		task: work.name,
		passed: on.filter((r) => r.checks[index] === "1").length,
		unexpectedWhileOff: off.filter((r) => r.checks[index] === "1").length,
	}))
	// Separate dependency check. Never install an extension or contact a vault.
	yield* bark.send(ShellCommand.cases.SaveMod.make({ profile, manifest: ONE_PASSWORD_MOD }))
	const password = yield* bark.until("1Password provider state", (s) =>
		s.mods.some((m) => m.manifest.provider !== undefined),
	)
	const onePassword = password.mods.find((m) => m.manifest.provider)?.providerState
	const result = {
		pairs,
		extensions: password.extensions.length,
		checks,
		otherHost: outside.checks,
		imagesLoaded: { on: on.filter((r) => r.adLoaded).length, off: off.filter((r) => r.adLoaded).length },
		onePassword,
		firstContentfulPaintMs: { on: timings(on), off: timings(off) },
	}
	return { result, rows }
})

const bench = Command.make(
	"bench-mods",
	{
		pairs: Flag.Int("pairs").pipe(Flag.withDefault(30)),
		out: Flag.String("out").pipe(Flag.optional),
	},
	({ pairs, out }) =>
		Effect.gen(function* () {
			if (pairs < 1) return yield* new BenchError({ message: "Choose a positive number of pairs" })
			const report = yield* Effect.scoped(measure(pairs))
			const { result } = report
			yield* Console.log(JSON.stringify(result, null, 2))
			if (Option.isSome(out)) {
				const fs = yield* FileSystem.FileSystem
				yield* fs.writeFileString(out.value, JSON.stringify(report, null, 2) + "\n")
			}
			if (
				result.checks.some((c) => c.passed !== pairs || c.unexpectedWhileOff) ||
				result.otherHost !== "00000" ||
				result.firstContentfulPaintMs.on.missed ||
				result.firstContentfulPaintMs.off.missed ||
				result.imagesLoaded.off !== pairs ||
				result.extensions
			)
				return yield* new BenchError({ message: "A workload, control or paint measurement failed" })
		}),
)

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
