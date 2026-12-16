/**
 * What every trial run must still be at its end, whatever its checks did (`docs/testing.md`, "Scenario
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
	/**
	 * Whether a stall past its budget is only said, not failed: a runner VM and a loaded Mac measure
	 * differently. `BARK_TRIAL_BUDGETS=strict` fails it.
	 */
	readonly reportOnly: boolean
}

export const DEFAULT_BUDGETS: Budgets = {
	longestStallMs: 1500,
	helpersSettleMs: 5000,
	extraHelpers: 0,
	quitMs: 20_000,
	reportOnly: true,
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
		// A loaded Mac stalls as a runner VM does: a stall fails the run only when asked (`strict`).
		reportOnly: env.BARK_TRIAL_BUDGETS !== "strict",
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
 * How a line says something went wrong, by who wrote it: Chromium's log (`[…:ERROR:file.cc(12)] …`), Bark's
 * own logger (`[15:37:27.179] ERROR (#9): …`), and an error a runtime throws or a Swift fault
 * (`TypeError: …`, `Fatal error: …`). A line that merely has the word in it, as a page's title may, is
 * not one.
 */
const FAULTS: ReadonlyArray<RegExp> = [
	/:(ERROR|FATAL):/,
	/^\[[\d:.]+\] (ERROR|FATAL) \(/,
	/^(?:\w*Error|error|Fatal error|fault):/,
]

/** What the run said that it should never say: a fault or an error, other than those `allowed` names. */
export const faultLines = (lines: ReadonlyArray<string>, allowed: ReadonlyArray<RegExp>) =>
	lines.filter(
		(line) => FAULTS.some((fault) => fault.test(line)) && !allowed.some((allow) => allow.test(line)),
	)

export interface Process {
	readonly pid: number
	readonly parent: number
	/**
	 * Its kind: the executable's name, and Chromium's kind of helper where it says (`bark-rune renderer`,
	 * `bark-rune utility network.mojom.NetworkService`), or WebKit's service (`com.apple.WebKit.WebContent`).
	 */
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

/** WebKit's services, which launchd starts for the app that asks: its web content, networking and GPU. */
const WEBKIT_SERVICE = /^com\.apple\.WebKit\./

/**
 * Bark's helpers: every process `root` started, and theirs, with WebKit's services working for them. A
 * service's parent is launchd, so it is found by the process macOS holds responsible for it
 * (`responsibleOf`): one of the run's, Bark started as its own app (`OwnApp.swift`). Other services
 * macOS keeps warm for any process, such as Metal's shader compiler, are not Bark's to close.
 */
export const helpersUnder = (
	processes: ReadonlyArray<Process>,
	root: number,
	responsibleOf: (pid: number) => number | undefined,
) => {
	const started = descendants(processes, root)
	const ours = new Set([root, ...started.map((each) => each.pid)])
	const served = processes.filter(
		(each) =>
			WEBKIT_SERVICE.test(each.name) && !ours.has(each.pid) && ours.has(responsibleOf(each.pid) ?? -1),
	)
	return [...started, ...served]
}

/** How many helpers of each kind there are. */
export const kindsOf = (names: ReadonlyArray<string>) => {
	const counts = new Map<string, number>()
	for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
	return counts
}

/**
 * The kinds of helper a browser keeps one of warm for the next page, which a page's closing may leave:
 * Chromium's spare renderer (`SpareRenderProcessHostManager`) and WebKit's prewarmed web content process.
 */
const SPARE = /( renderer|com\.apple\.WebKit\.WebContent)$/

/**
 * The kinds of helper there are more of than at the start, past one spare of a kind kept warm and
 * `extra` of any kind, each with its counts.
 */
export const leftover = (before: ReadonlyArray<string>, after: ReadonlyArray<string>, extra = 0) => {
	const started = kindsOf(before)
	return [...kindsOf(after)].flatMap(([kind, count]) => {
		const was = started.get(kind) ?? 0
		const allowed = was + extra + (SPARE.test(kind) ? 1 : 0)
		return count > allowed ? [{ kind, before: was, after: count }] : []
	})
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
	else {
		const left = leftover(helpers.before, helpers.after, budgets.extraHelpers)
		if (left.length > 0)
			failures.push(
				`Helper processes left ${budgets.helpersSettleMs} ms after the tabs closed: ` +
					left
						.map(({ kind, before, after }) => `${after} ${kind} (${before} at the start)`)
						.join(", "),
			)
	}
	if (observed.quitMs === undefined) failures.push(`Bark did not quit within ${budgets.quitMs} ms`)
	else if (signal !== null || code !== 0) failures.push(`Bark quit with code ${code} and signal ${signal}`)
	return { failures, said }
}
