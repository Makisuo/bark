/**
 * What the sidebar costs between a state from the shell and the patch for the native side, with many tabs.
 * It needs no native host, so it runs anywhere: `bun run bench:ui [tabs]`.
 */
import { type BrowserState, ProfileId, TabId } from "@bark/protocol"
import { Effect, Queue } from "effect"
import { TestShell, testShell } from "../test-shell.ts"
import { selected, sidebar } from "./fixture.ts"
import type { Patch } from "./Host.ts"
import { mountShell } from "./Shell.ts"
import { encodeLine } from "./Wire.ts"

const count = Number(process.argv[2] ?? 1000)
const only = process.argv[3]

const report = (name: string, values: number[], nodes: number, bytes: number) => {
	values.sort((a, b) => a - b)
	const at = (p: number) => (values[Math.ceil(p * values.length) - 1] ?? 0).toFixed(3).padStart(9)
	console.log(
		`${name.padEnd(30)} p50 ${at(0.5)}  p95 ${at(0.95)}  worst ${at(1)} ms  ${nodes} nodes ${bytes} bytes`,
	)
}

const program = Effect.gen(function* () {
	const shell = yield* TestShell
	const patches = yield* Queue.unbounded<Patch>()
	let bytes = 0
	yield* mountShell((patch) => {
		bytes = encodeLine({ _tag: "Patch", patch }).length
		Queue.offerUnsafe(patches, patch)
	})
	yield* Queue.take(patches)
	const base = sidebar(count)
	const mounting = performance.now()
	yield* shell.state(base)
	const first = yield* Queue.take(patches)
	report("mount", [performance.now() - mounting], first.put.length, bytes)

	const run = (name: string, change: (i: number) => BrowserState, times = 60) =>
		Effect.gen(function* () {
			if (only && !name.includes(only)) return
			const durations: number[] = []
			let nodes = 0
			for (let i = 0; i < times + 15; i++) {
				const next = change(i)
				const start = performance.now()
				yield* shell.state(next)
				const patch = yield* Queue.take(patches)
				if (i >= 15) durations.push(performance.now() - start)
				nodes = patch.put.length
				yield* Effect.yieldNow
				yield* Queue.clear(patches)
			}
			report(name, durations, nodes, bytes)
		})
	const edit = (index: number, change: Partial<BrowserState["tabs"][number]>) =>
		selected(
			{ ...base, tabs: base.tabs.map((tab, i) => (i === index ? { ...tab, ...change } : tab)) },
			"0",
		)
	yield* run("select a tab", (i) => selected(base, String((i % 2) + 1)))
	yield* run("a tab's title", (i) => edit(3, { title: `Loading ${i}` }))
	yield* run("a tab's loading", (i) => edit(3, { loading: i % 2 === 0 }))
	yield* run("resize", (i) => ({ ...base, sidebarWidth: 281 + i }))
	yield* run("open or close a tab", (i) =>
		selected({ ...base, tabs: i % 2 ? base.tabs : base.tabs.slice(1) }, "5"),
	)
	let order = base.tabs
	yield* run("last tab to front", () => {
		order = [...order.slice(-1), ...order.slice(0, -1)]
		return selected({ ...base, tabs: order }, "0")
	})
	const [profile] = base.profiles
	if (!profile) throw new Error("Missing the fixture's profile")
	const profiles = ["one", "two", "three"].map((name) => ({
		...profile,
		id: ProfileId.make(name),
		name,
		tabs: base.tabs.map((tab) => ({
			...tab,
			id: TabId.make(`${name}-${tab.id}`),
			title: `${name} ${tab.title}`,
		})),
		activeTabId: TabId.make(`${name}-0`),
	}))
	yield* run(
		"switch profile",
		(i) => {
			const to = profiles[i % 3] ?? profile
			return { ...base, profiles, activeProfileId: to.id, tabs: to.tabs, activeTabId: to.activeTabId }
		},
		30,
	)
}).pipe(Effect.scoped, Effect.provide(testShell()), Effect.timeout("300 seconds"))
await Effect.runPromise(program)

process.exit(0)
