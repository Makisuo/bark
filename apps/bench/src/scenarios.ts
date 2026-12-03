/**
 * What people do all day in a browser, as benchmarks: switching tabs quickly, keeping a lot of them, and
 * moving between profiles. Each scenario starts Bark afresh, sets the scene, then measures phases. A
 * phase records the UI's frames and the main process's stalls while it runs, and how long each step took
 * to show.
 */
import { type BrowserState, type ProfileId, ShellCommand, type Tab, type TabId } from "@bark/protocol"
import { Effect, FileSystem } from "effect"
import { join } from "node:path"
import { type Arrival, type Bark, BenchError, launch, type SeedProfile } from "./bark.ts"
import type { CdpError } from "./cdp.ts"
import { TestSite } from "./site.ts"
import {
	type CompositorStats,
	compositorStats,
	type FrameStats,
	frameStats,
	type LatencyStats,
	latencyStats,
	refreshInterval,
	type StallStats,
	stallStats,
} from "./stats.ts"

export interface PhaseResult {
	readonly name: string
	/** The UI's frames as its compositor drew them: what someone looking sees. */
	readonly compositor: CompositorStats
	/** The UI's frames as its main thread ran them (`requestAnimationFrame`). */
	readonly frames: FrameStats
	readonly stalls: StallStats
	/** How long each kind of step took to show, in ms. */
	readonly latencies: Readonly<Record<string, LatencyStats>>
	/** How many states the shell sent the UI, and the size of the last one as JSON, in KB. */
	readonly states: { readonly sent: number; readonly kb: number }
}

export interface ScenarioResult {
	readonly name: string
	readonly description: string
	/** The display's refresh interval as the UI saw it, in ms. */
	readonly refreshMs: number
	readonly phases: ReadonlyArray<PhaseResult>
	readonly processes: { readonly renderers: number; readonly memoryMb: number }
	/** What the scenario measured once rather than per phase, such as how long launching took, in ms. */
	readonly notes: Readonly<Record<string, number>>
}

export interface Scenario {
	readonly name: string
	readonly description: string
	readonly profiles: (site: TestSite["Service"]) => ReadonlyArray<SeedProfile>
	readonly run: (
		bark: Bark,
		site: TestSite["Service"],
		measure: Measure,
		note: (name: string, ms: number) => Effect.Effect<void>,
	) => Effect.Effect<void, Failure>
}

type Failure = BenchError | CdpError

/** Runs a phase: `steps` with the frames and stalls recorded, and their latencies, under `name`. */
type Measure = (
	name: string,
	steps: Effect.Effect<Readonly<Record<string, ReadonlyArray<number | null>>>, Failure>,
) => Effect.Effect<void, Failure>

const ACTIVE_PANE = ".profile-pane.active"
const row = (id: TabId) => `${ACTIVE_PANE} [data-tab="${id}"]`
const selectedRow = (id: TabId) => `${row(id)}.active`

/** A phase's name as part of a file name. */
const slug = (name: string) =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")

const range = (count: number, from = 0) => Array.from({ length: count }, (_, index) => from + index)

/** How long after `start` an arrival came, or `null` when it never did. */
const since = (start: number, arrival: Arrival) =>
	arrival.pipe(Effect.map((time) => (time === null ? null : time - start)))

/** Waits out what is left of a step `interval` ms long that began at `start`. */
const pace = (start: number, interval: number) =>
	Effect.sleep(Math.max(0, interval - (performance.now() - start)))

/** Opens each URL as a Today tab, one after another, and waits until they have all loaded. */
const openToday = (bark: Bark, urls: ReadonlyArray<string>, interval = 0) =>
	Effect.gen(function* () {
		for (const url of urls) {
			const start = performance.now()
			yield* bark.send(ShellCommand.cases.OpenTab.make({ input: url }))
			yield* pace(start, interval)
		}
		yield* bark.loaded(urls)
	})

/** Closes the active profile's tabs that are not on the test site: the start page a new profile opens. */
const closeStrays = (bark: Bark, site: string) =>
	Effect.gen(function* () {
		const state = yield* bark.state
		for (const tab of state.tabs)
			if (!tab.url.includes(site)) yield* bark.send(ShellCommand.cases.CloseTab.make({ id: tab.id }))
		yield* bark.until("the start page to close", (now) => now.tabs.every((tab) => tab.url.includes(site)))
	})

const tabsIn = (state: BrowserState, zone: Tab["zone"]) => state.tabs.filter((tab) => tab.zone === zone)

/**
 * Clicks each tab's row in turn and waits for the switch: the row drawn selected in the sidebar, and the
 * tab's page on screen. The next click comes `interval` ms after the last one, or once both showed.
 */
const clickThrough = (bark: Bark, order: ReadonlyArray<Tab>, interval: number) =>
	Effect.gen(function* () {
		const selected: Array<number | null> = []
		const visible: Array<number | null> = []
		const page: Array<number | null> = []
		for (const tab of order) {
			const drawn = yield* bark.painted(selectedRow(tab.id))
			const told = yield* bark.shown(tab.url, "visible")
			const shown = yield* bark.shown(tab.url, "shown")
			const start = performance.now()
			yield* bark.click(row(tab.id))
			selected.push(yield* since(start, drawn))
			visible.push(yield* since(start, told))
			page.push(yield* since(start, shown))
			yield* pace(start, interval)
		}
		return { "row selected": selected, "page visible": visible, "page drawn": page }
	})

/** Every `step`th of the tabs, wrapping round, `count` times: a walk that never stays on one. */
const walk = <A>(items: ReadonlyArray<A>, count: number, step: number) =>
	range(count).flatMap((index) => {
		const item = items[(index * step + 1) % items.length]
		return item === undefined ? [] : [item]
	})

const tabSwitching: Scenario = {
	name: "tab-switching",
	description: "Switching quickly between 12 open tabs, by clicking their rows and with Ctrl-Tab held",
	profiles: () => [{ name: "Personal", favorites: [], pinned: [] }],
	run: (bark, site, measure) =>
		Effect.gen(function* () {
			const urls = range(12).map(site.url)
			yield* openToday(bark, urls)
			yield* closeStrays(bark, "localhost")
			const tabs = tabsIn(yield* bark.state, "Today")
			// Once round, so every tab has drawn and the walk measures switching, not first loads.
			yield* clickThrough(bark, tabs, 0)
			yield* Effect.sleep("1 second")

			yield* measure("click a row every 150 ms", clickThrough(bark, walk(tabs, 40, 5), 150))
			yield* measure("click as fast as it shows", clickThrough(bark, walk(tabs, 40, 7), 0))
			yield* measure(
				"Ctrl-Tab held (30 a second)",
				Effect.gen(function* () {
					for (const _ of range(60)) {
						const start = performance.now()
						yield* bark.send(ShellCommand.cases.RunAction.make({ id: "NextTab" }))
						yield* pace(start, 33)
					}
					yield* Effect.sleep("300 millis")
					return {}
				}),
			)
		}),
}

/**
 * A profile as a heavy user's is: Favorites and Pinned tabs that came back asleep, and Today tabs opened
 * while it runs. Measures how long the sidebar takes to come up with the saved tabs, opening the Today
 * tabs, sitting idle, clicking between open tabs, waking sleeping ones and scrolling the sidebar.
 */
const lotsOfTabs = (name: string, favorites: number, pinned: number, open: number): Scenario => ({
	name,
	description: `${favorites} Favorites and ${pinned} Pinned tabs asleep, ${open} Today tabs open (${favorites + pinned + open} in all)`,
	profiles: (site) => [
		{
			name: "Personal",
			favorites: range(favorites, 10_000).map(site.url),
			pinned: range(pinned, 20_000).map(site.url),
		},
	],
	run: (bark, site, measure, note) =>
		Effect.gen(function* () {
			const saved = yield* bark.until(
				"the saved tabs",
				(state) => state.tabs.length >= favorites + pinned,
			)
			// The last saved row is the last the sidebar draws. It is seen at the frame after it is drawn or at
			// the next look at the state (every 50 ms), whichever is later.
			const last = saved.tabs.at(-1)
			if (last !== undefined) {
				const drawn = yield* yield* bark.painted(row(last.id))
				if (drawn !== null) yield* note("sidebar drawn after launch", drawn - bark.startedAt)
			}
			yield* closeStrays(bark, "localhost")
			const urls = range(open).map(site.url)
			yield* measure(
				`open ${open} tabs, one every 100 ms`,
				openToday(bark, urls, 100).pipe(Effect.as({})),
			)
			yield* Effect.sleep("2 seconds")
			yield* measure("idle for 3 s", Effect.sleep("3 seconds").pipe(Effect.as({})))

			const state = yield* bark.state
			const today = tabsIn(state, "Today")
			yield* measure("click between open tabs", clickThrough(bark, walk(today, 30, 7), 150))

			// A sleeping tab wakes when it is selected: its page is made and loads. The walk spreads over the
			// whole of Pinned, so it reaches rows far down the list.
			const sleeping = tabsIn(state, "Pinned")
			yield* measure(
				"wake sleeping Pinned tabs",
				Effect.gen(function* () {
					const selected: Array<number | null> = []
					const painted: Array<number | null> = []
					for (const tab of walk(sleeping, 15, Math.max(9, Math.floor(sleeping.length / 15)))) {
						const drawn = yield* bark.painted(selectedRow(tab.id))
						const paint = yield* bark.shown(tab.url, "paint")
						const start = performance.now()
						yield* bark.click(row(tab.id))
						selected.push(yield* since(start, drawn))
						painted.push(yield* since(start, paint))
						yield* pace(start, 300)
					}
					return { "row selected": selected, "first paint": painted }
				}),
			)

			yield* measure(
				"scroll the sidebar",
				Effect.gen(function* () {
					for (const delta of [...range(40).map(() => 120), ...range(40).map(() => -120)]) {
						const start = performance.now()
						yield* bark.wheel(`${ACTIVE_PANE} .tab-scroll`, delta)
						yield* pace(start, 16)
					}
					yield* Effect.sleep("300 millis")
					return {}
				}),
			)
		}),
})

const manyTabs = lotsOfTabs("many-tabs", 10, 150, 40)
/** An Arc import's worth: a thousand tabs, nearly all of them asleep, as they come back at launch. */
const thousandTabs = lotsOfTabs("thousand-tabs", 20, 930, 50)

const PROFILES = 4
const PROFILE_PINNED = 30
const PROFILE_OPEN = 5

const profileName = (index: number) => `Bench ${index + 1}`

const profileSwitching: Scenario = {
	name: "profile-switching",
	description: `${PROFILES} profiles, each with ${PROFILE_PINNED} Pinned tabs asleep and ${PROFILE_OPEN} Today tabs open`,
	profiles: (site) =>
		range(PROFILES).map((index) => ({
			name: profileName(index),
			favorites: [],
			pinned: range(PROFILE_PINNED, 3000 + index * 100).map(site.url),
		})),
	run: (bark, site, measure) =>
		Effect.gen(function* () {
			const first = yield* bark.until("every profile", (state) => state.profiles.length === PROFILES)
			const profiles = first.profiles.map((profile) => profile.id)
			/** The page each profile shows: the last tab opened in it. */
			const shows = new Map<ProfileId, string>()
			for (const [index, id] of profiles.entries()) {
				yield* bark.send(ShellCommand.cases.SelectProfile.make({ id }))
				yield* bark.until(`profile ${index + 1}`, (state) => state.activeProfileId === id)
				const urls = range(PROFILE_OPEN, 4000 + index * 100).map(site.url)
				yield* openToday(bark, urls)
				yield* closeStrays(bark, "localhost")
				const last = urls.at(-1)
				if (last !== undefined) shows.set(id, last)
			}
			yield* bark.send(
				ShellCommand.cases.SelectProfile.make({ id: profiles[0] ?? first.activeProfileId }),
			)
			yield* Effect.sleep("1 second")

			/**
			 * The profiles `count` steps take from the one on screen: towards the last, then back towards the
			 * first, as Next Profile and Previous Profile stop at the ends rather than wrap round.
			 */
			const bounce = (from: number, count: number) => {
				const steps: Array<{ readonly index: number; readonly forward: boolean }> = []
				let at = from
				let forward = true
				for (const _ of range(count)) {
					if (at + (forward ? 1 : -1) < 0 || at + (forward ? 1 : -1) >= profiles.length)
						forward = !forward
					at += forward ? 1 : -1
					steps.push({ index: at, forward })
				}
				return steps
			}
			const onScreen = Effect.map(bark.state, (state) =>
				Math.max(0, profiles.indexOf(state.activeProfileId)),
			)
			const step = (forward: boolean) =>
				bark.send(
					ShellCommand.cases.RunAction.make({ id: forward ? "NextProfile" : "PreviousProfile" }),
				)

			/** Goes to another profile `count` times by `go`, each `interval` ms after the last. */
			const stepThrough = (
				count: number,
				interval: number,
				go: (index: number, forward: boolean) => Effect.Effect<void, Failure>,
			) =>
				Effect.gen(function* () {
					const drawn: Array<number | null> = []
					const visible: Array<number | null> = []
					const shown: Array<number | null> = []
					for (const { index, forward } of bounce(yield* onScreen, count)) {
						const to = profiles[index]
						if (to === undefined) continue
						const page = shows.get(to)
						const pane = yield* bark.painted(`${ACTIVE_PANE}[aria-label="${profileName(index)}"]`)
						const pageTold =
							page === undefined ? Effect.succeed(null) : yield* bark.shown(page, "visible")
						const pageShown =
							page === undefined ? Effect.succeed(null) : yield* bark.shown(page, "shown")
						const start = performance.now()
						yield* go(index, forward)
						drawn.push(yield* since(start, pane))
						visible.push(yield* since(start, pageTold))
						shown.push(yield* since(start, pageShown))
						yield* pace(start, interval)
					}
					return { "sidebar switched": drawn, "page visible": visible, "page drawn": shown }
				})

			yield* measure(
				"⌥⌘→ / ⌥⌘← every 400 ms",
				stepThrough(20, 400, (_, forward) => step(forward)),
			)
			yield* measure(
				"click profile icons every 400 ms",
				stepThrough(20, 400, (index) =>
					bark.click(`button.space[aria-label="${profileName(index)}"]`),
				),
			)
			yield* measure(
				"⌥⌘→ / ⌥⌘← held (15 a second)",
				Effect.gen(function* () {
					for (const { forward } of bounce(yield* onScreen, 30)) {
						const start = performance.now()
						yield* step(forward)
						yield* pace(start, 66)
					}
					yield* Effect.sleep("500 millis")
					return {}
				}),
			)
		}),
}

export const SCENARIOS: ReadonlyArray<Scenario> = [tabSwitching, manyTabs, thousandTabs, profileSwitching]

/**
 * Starts Bark for the scenario, runs it, and puts together what it measured. With `profiles`, each phase
 * also runs under the CPU profilers, whose profiles go to that directory; with `traces`, under Chromium's
 * tracing, whose traces go to that one. Either slows the run, so its numbers are not comparable with a run
 * without.
 */
export const runScenario = (scenario: Scenario, profiles?: string, traces?: string) =>
	Effect.scoped(
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const site = yield* TestSite
			const bark = yield* launch(scenario.profiles(site))
			const refreshMs = refreshInterval(yield* bark.idleFrames)
			const phases: Array<PhaseResult> = []
			const measure: Measure = (name, steps) =>
				Effect.gen(function* () {
					yield* Effect.logInfo(`${scenario.name}: ${name}`)
					const profiled =
						profiles === undefined
							? steps
							: bark.profile(steps).pipe(
									Effect.tap(({ ui, main }) => {
										const file = (process: string) =>
											join(
												profiles,
												`${scenario.name}-${slug(name)}-${process}.cpuprofile`,
											)
										return Effect.all([
											fs.writeFileString(file("ui"), ui),
											fs.writeFileString(file("main"), main),
										]).pipe(
											Effect.mapError(
												(cause) => new BenchError({ message: cause.message }),
											),
										)
									}),
									Effect.map(({ result }) => result),
								)
					const { result, frames, states, stalls, trace } = yield* bark.record(
						profiled,
						traces !== undefined,
					)
					if (traces !== undefined)
						yield* fs
							.writeFileString(join(traces, `${scenario.name}-${slug(name)}.json`), trace)
							.pipe(Effect.mapError((cause) => new BenchError({ message: cause.message })))
					const compositor = yield* Effect.fromOption(compositorStats(trace, bark.uiPid)).pipe(
						Effect.mapError(
							() => new BenchError({ message: `The trace of ${name} did not read` }),
						),
					)
					phases.push({
						name,
						compositor,
						states: { sent: states.sent, kb: Math.round(states.bytes / 1024) },
						frames: frameStats(frames, refreshMs),
						stalls: stallStats(stalls),
						latencies: Object.fromEntries(
							Object.entries(result).map(([kind, samples]) => [kind, latencyStats(samples)]),
						),
					})
				})
			const notes: Record<string, number> = {}
			const note = (key: string, ms: number) => Effect.sync(() => void (notes[key] = ms))
			yield* scenario.run(bark, site, measure, note)
			const processes = yield* bark.processes
			const result: ScenarioResult = {
				name: scenario.name,
				description: scenario.description,
				refreshMs,
				phases,
				processes,
				notes,
			}
			return result
		}),
	)
