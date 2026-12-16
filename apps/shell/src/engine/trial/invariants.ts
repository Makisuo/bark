/**
 * What every trial run must still be at its end, whatever its checks did (`docs/engines.md`, "Scenario
 * invariants"): Bark alive with no new crash report, no fault or error in its log, no main-thread stall
 * past its budget, its helper processes back to where they were once its tabs close, and a clean quit in
 * time. The launcher (`launcher.ts`) watches the process from outside; the run reports its own stalls
 * (`watchStalls`). Each decision here is a pure function of what was seen, with no clock of its own.
 */
import { Clock, Effect, Fiber, Ref, Schedule, type Scope } from "effect"

export interface Budgets {
	/** The longest a main thread may be blocked once the checks start, in milliseconds. */
	readonly longestStallMs: number
	/** How long after the checks end, with their tabs closed, the helper processes have to go. */
	readonly helpersSettleMs: number
	/** How many helper processes more than at the start may be left after that. */
	readonly extraHelpers: number
	/** How long the quit may take, from being asked to the process gone. */
	readonly quitMs: number
	/** Whether a stall past its budget is only said, not failed: a runner VM measures differently. */
	readonly reportOnly: boolean
}

export const DEFAULT_BUDGETS: Budgets = {
	longestStallMs: 1500,
	helpersSettleMs: 5000,
	extraHelpers: 0,
	quitMs: 20_000,
	reportOnly: false,
}

/** Budgets from the environment (`BARK_TRIAL_*`), each a whole number of milliseconds or processes. */
export const readBudgets = (env: Readonly<Record<string, string | undefined>>): Budgets => {
	const whole = (name: string, fallback: number) => {
		const value = env[name]
		if (value === undefined || value === "") return fallback
		if (!/^\d+$/.test(value)) throw new Error(`${name} is ${value}, not a whole number`)
		return Number.parseInt(value, 10)
	}
	return {
		longestStallMs: whole("BARK_TRIAL_STALL_MS", DEFAULT_BUDGETS.longestStallMs),
		helpersSettleMs: whole("BARK_TRIAL_HELPERS_MS", DEFAULT_BUDGETS.helpersSettleMs),
		extraHelpers: whole("BARK_TRIAL_EXTRA_HELPERS", DEFAULT_BUDGETS.extraHelpers),
		quitMs: whole("BARK_TRIAL_QUIT_MS", DEFAULT_BUDGETS.quitMs),
		reportOnly: env.BARK_TRIAL_BUDGETS === "report",
	}
}

/** How long a thread was kept from what it was asked to do, each time it was asked. */
export interface Stalls {
	readonly longestMs: number
	/** How many waits were over 250 ms: a stall a person notices. */
	readonly noticed: number
}

const NO_STALLS: Stalls = { longestMs: 0, noticed: 0 }

const NOTICED_MS = 250

const addStall = (stalls: Stalls, waitedMs: number): Stalls => ({
	longestMs: Math.max(stalls.longestMs, waitedMs),
	noticed: stalls.noticed + (waitedMs > NOTICED_MS ? 1 : 0),
})

/**
 * Watches a thread until the scope closes: every `everyMs` it is asked something (`probe`), and how much
 * longer than `expectedMs` it took to answer is a stall. Each answer is one wait, counted once. The clock
 * is Effect's, so a test moves it.
 */
export const watchStalls = <E>(
	probe: Effect.Effect<unknown, E>,
	{ everyMs = 100, expectedMs = 0 }: { readonly everyMs?: number; readonly expectedMs?: number } = {},
): Effect.Effect<
	{ readonly read: Effect.Effect<Stalls>; readonly stop: Effect.Effect<void> },
	never,
	Scope.Scope
> =>
	Effect.gen(function* () {
		const seen = yield* Ref.make(NO_STALLS)
		const once = Effect.gen(function* () {
			const asked = yield* Clock.currentTimeMillis
			yield* probe
			const answered = yield* Clock.currentTimeMillis
			yield* Ref.update(seen, (stalls) => addStall(stalls, Math.max(0, answered - asked - expectedMs)))
		})
		const fiber = yield* Effect.forkScoped(
			once.pipe(Effect.repeat(Schedule.spaced(everyMs)), Effect.ignore),
		)
		return { read: Ref.get(seen), stop: Fiber.interrupt(fiber) }
	})

/**
 * Watches the process's own thread: a timer of `everyMs` that fires late was kept from running by
 * whatever held the thread, and how late it was is the stall.
 */
export const watchLateness = (everyMs = 100) =>
	watchStalls(Effect.sleep(everyMs), { everyMs: 0, expectedMs: everyMs })

/**
 * What the run said that it should never say: a line with `fault` or `error` in it, other than those
 * `allowed` names, each a known line that says nothing is wrong.
 */
export const faultLines = (lines: ReadonlyArray<string>, allowed: ReadonlyArray<RegExp>) =>
	lines.filter((line) => /\b(fault|error)\b/i.test(line) && !allowed.some((allow) => allow.test(line)))

export interface Process {
	readonly pid: number
	readonly parent: number
	/** The executable's name, and Chromium's kind of helper where it says (`bark-rune renderer`). */
	readonly name: string
}

/** A process's name from its command line: its executable's, with `--type` and `--utility-sub-type`. */
const nameOf = (args: string) => {
	const executable = args.split(" --")[0]?.split("/").pop() ?? args
	const type = /--type=(\S+)/.exec(args)?.[1]
	const utility = /--utility-sub-type=(\S+)/.exec(args)?.[1]
	return [executable, type, utility].filter(Boolean).join(" ")
}

/** `ps -A -o pid=,ppid=,args=`, read. */
export const readProcesses = (ps: string): ReadonlyArray<Process> =>
	ps.split("\n").flatMap((line) => {
		const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
		return match?.[1] && match[2] && match[3]
			? [{ pid: Number(match[1]), parent: Number(match[2]), name: nameOf(match[3]) }]
			: []
	})

/** Every process `root` started, and theirs in turn: Bark's helpers. */
export const descendants = (processes: ReadonlyArray<Process>, root: number) => {
	const found: Array<Process> = []
	const parents = new Set([root])
	for (let grew = true; grew;) {
		grew = false
		for (const each of processes)
			if (parents.has(each.parent) && !parents.has(each.pid)) {
				parents.add(each.pid)
				found.push(each)
				grew = true
			}
	}
	return found
}

/**
 * The helpers left after the tabs close, less Chromium's spare renderer: Chromium keeps one renderer warm
 * for the next navigation (`SpareRenderProcessHostManager`), which a page's closing may leave. One renderer
 * more than at the start is that one; a second is a page's that never went.
 */
export const withoutSpareRenderer = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) => {
	const renderers = (names: ReadonlyArray<string>) => names.filter((name) => / renderer$/.test(name)).length
	if (renderers(after) <= renderers(before)) return after
	const spare = after.findLastIndex((name) => / renderer$/.test(name))
	return after.filter((_, at) => at !== spare)
}

/** What the launcher saw of one engine's run. */
export interface Observed {
	/** Whether the process was still running when its checks ended. */
	readonly aliveAtEnd: boolean
	/** Whether the process was gone before it was asked to quit: in its checks, or while its helpers settled. */
	readonly goneBeforeQuit: boolean
	readonly crashReports: ReadonlyArray<string>
	readonly faults: ReadonlyArray<string>
	/** The stalls of each thread watched, by its name. */
	readonly stalls: Readonly<Record<string, Stalls>>
	/**
	 * The commands of Bark's helper processes once the first page was in, and once the checks' tabs had
	 * closed and settled.
	 */
	readonly helpers:
		| { readonly before: ReadonlyArray<string>; readonly after: ReadonlyArray<string> }
		| undefined
	/** How long the quit took, or nothing when it never ended in time. */
	readonly quitMs: number | undefined
	/** The process's exit code and signal. */
	readonly exit: { readonly code: number | null; readonly signal: string | null }
}

/** What broke the invariants, as failures, and what is only said: budgets in `reportOnly`. */
export const judge = (observed: Observed, budgets: Budgets) => {
	const failures: Array<string> = []
	const said: Array<string> = []
	const { code, signal } = observed.exit
	if (observed.goneBeforeQuit)
		failures.push(
			`Bark was gone ${observed.aliveAtEnd ? "while its helpers settled" : "before its checks ended"}, ` +
				`with code ${code} and signal ${signal}`,
		)
	for (const report of observed.crashReports) failures.push(`New crash report: ${report}`)
	for (const line of observed.faults) failures.push(`Fault in the log: ${line}`)
	for (const [thread, stalls] of Object.entries(observed.stalls))
		if (stalls.longestMs > budgets.longestStallMs)
			(budgets.reportOnly ? said : failures).push(
				`The ${thread} stalled for ${stalls.longestMs} ms, past its ${budgets.longestStallMs} ms budget`,
			)
	// A run gone before its quit has no helpers left to count, and no quit to judge: its going is the failure.
	if (observed.goneBeforeQuit) return { failures, said }
	const { helpers } = observed
	if (helpers === undefined) failures.push("Bark's helper processes were not counted")
	else if (helpers.after.length > helpers.before.length + budgets.extraHelpers) {
		const left = [...helpers.after]
		for (const each of helpers.before) {
			const at = left.indexOf(each)
			if (at >= 0) left.splice(at, 1)
		}
		failures.push(
			`${helpers.after.length} helper processes ${budgets.helpersSettleMs} ms after the tabs closed, ` +
				`${helpers.before.length} at the start: ${left.join(", ")}`,
		)
	}
	if (observed.quitMs === undefined) failures.push(`Bark did not quit within ${budgets.quitMs} ms`)
	else if (signal !== null || code !== 0) failures.push(`Bark quit with code ${code} and signal ${signal}`)
	return { failures, said }
}
