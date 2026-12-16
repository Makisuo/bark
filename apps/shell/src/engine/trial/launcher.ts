/**
 * Development only: runs Bark Rune's smoke test against the local check site, once for each engine the
 * build has (passed by the build script), each on a throwaway profile and a check site of its own.
 *
 * Each run makes its engine the browser's (`BARK_ENGINE`), with the platform's engines after it: Chromium's
 * opens the check site in Chromium, with WebKit for the sites whose rule says so, and WebKit's runs WebKit
 * alone. Where the native process was built without Chromium only WebKit's runs.
 * `BARK_SMOKE_ENGINES=webkit` or `=chromium` picks one.
 *
 * Run one engine at a time. Visible windows need focus, and hidden windows still share
 * the GPU when replaying each input in a separate Rune process.
 *
 * A smoke run is headless unless `--visible` asks to watch it (`scripts/headless.ts`, which sets
 * `BARK_HEADLESS`): its windows are ordered in but clear and out of reach, and it never becomes the active
 * app (`native/macos/Headless.swift`), so several runs, each with a profile and a check site of its own,
 * can run beside a person's work. Its input is replayed against a copy of the Rune tree
 * (`BARK_RUNE_INPUT=offscreen`, the default); `BARK_RUNE_INPUT=appkit` sends it through AppKit instead,
 * as events made in the process, which a headless window takes too.
 */
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { Option, Schema } from "effect"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import type { Readable } from "node:stream"
import { serveCheck } from "./check.ts"
import { writeElectronFixture } from "./electron-fixture.ts"
import { writeExtensionFixture } from "./extension-fixture.ts"
import {
	type Budgets,
	descendants,
	faultLines,
	judge,
	type Observed,
	readBudgets,
	readProcesses,
	type Stalls,
	withoutSpareRenderer,
} from "./invariants.ts"

/** An engine's run, by its tag. */
type Engine = string

const built: ReadonlyArray<Engine> = process.argv.slice(2)
const asked = process.env.BARK_SMOKE_ENGINES?.split(",").map((each) => each.trim())
const missing = asked?.filter((engine) => !built.includes(engine)) ?? []
if (missing.length > 0)
	throw new Error(
		`This build of Bark has no ${missing.join(" or ")}: it has ${built.join(" and ")}` +
			" (BARK_CHROMIUM=0 leaves Chromium out)",
	)
const engines = built.filter((engine) => asked === undefined || asked.includes(engine))
if (engines.length === 0)
	throw new Error("No engine to run: BARK_SMOKE_ENGINES is " + process.env.BARK_SMOKE_ENGINES)
/** How the run's input reaches Rune: replayed offscreen unless `BARK_RUNE_INPUT=appkit`. */
const input = process.env.BARK_RUNE_INPUT === "appkit" ? "appkit" : "offscreen"
const children = new Set<ReturnType<typeof spawn>>()
/** Whether the trial is stopping (a signal, or its time ran out): it fails, and starts no other run. */
let stopping = false
const stop = () => {
	stopping = true
	process.exitCode = 1
	for (const child of children) child.kill()
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, stop)

/** Each line a run writes, marked with its engine, and kept in `lines`. */
const mark = (from: Readable | null, engine: Engine, to: NodeJS.WriteStream, lines: Array<string>) => {
	if (!from) return
	createInterface({ input: from }).on("line", (line) => {
		lines.push(line)
		to.write(`[${engine}] ${line}\n`)
	})
}

/** Where macOS writes a crashed process's report. */
const REPORTS = join(homedir(), "Library/Logs/DiagnosticReports")

/** What a crash report says of the process it is about: its id, its parent's, and who answers for it. */
const ReportHeader = Schema.Struct({
	pid: Schema.optional(Schema.Int),
	parentPid: Schema.optional(Schema.Int),
	responsiblePid: Schema.optional(Schema.Int),
})
const readHeader = Schema.decodeUnknownOption(Schema.fromJsonString(ReportHeader))

/**
 * The crash reports written since `since` by the run's process `root` and the processes under it: the
 * native process (`bark-rune`) and Chromium's helpers. Another Bark running beside it is not this run's.
 */
const crashReportsSince = (since: number, root: number | undefined, seen: Iterable<number> = []) => {
	if (process.platform !== "darwin" || root === undefined || !existsSync(REPORTS)) return []
	// A report is a line of JSON about the report, then the report as JSON.
	const reports = readdirSync(REPORTS).flatMap((name) => {
		try {
			if (!name.endsWith(".ips") || statSync(join(REPORTS, name)).mtimeMs < since) return []
			const body = readFileSync(join(REPORTS, name), "utf8")
			const header = Option.getOrUndefined(readHeader(body.slice(body.indexOf("\n") + 1)))
			return header ? [{ name, ...header }] : []
		} catch {
			// Gone, or not this user's to read, since it was listed: not a report of this run's.
			return []
		}
	})
	// The processes seen under the run too: a helper that crashes has a living parent, with no report.
	const ours = new Set([root, ...seen])
	const found = new Set<string>()
	// Each pass takes the reports of processes under one already found.
	for (let grew = true; grew;) {
		grew = false
		for (const report of reports) {
			if (found.has(report.name)) continue
			if (
				[report.pid, report.parentPid, report.responsiblePid].some(
					(pid) => pid !== undefined && ours.has(pid),
				)
			) {
				found.add(report.name)
				if (report.pid !== undefined) ours.add(report.pid)
				grew = true
			}
		}
	}
	return [...found]
}

/** The scenario invariants' budgets (`invariants.ts`), `BARK_TRIAL_*` in the environment. */
const budgets: Budgets = readBudgets(process.env)

/**
 * Lines with `error` in them that say nothing is wrong, each with why. Chromium logs these itself on every
 * run; anything else of Chromium's, and any line of Bark's, fails the run.
 */
const KNOWN_LINES: ReadonlyArray<RegExp> = [
	// The sandbox asks to be a background process, which a bundled app's helper may not be.
	/:ERROR:sandbox\/mac\/system_services\.cc\(?\d*\)?:?\d*\] SetApplicationIsDaemon/,
	// Chromium lowering a background helper's priority, which macOS refuses a process it did not launch.
	/:ERROR:base\/process\/process_mac\.cc\(?\d*\)?:?\d*\] task_policy_set TASK_(CATEGORY|SUPPRESSION)_POLICY/,
	// Chrome's in-product help, which CEF's browser never initialises.
	/:ERROR:chrome\/browser\/ui\/views\/user_education\/.*IPH will not be shown/,
]

/**
 * Chromium's services a page starts and Chromium keeps for the next, not for the page: they are left out of
 * the helpers counted, each with why.
 */
const LASTING_HELPERS: ReadonlyArray<RegExp> = [
	// Started by the first page that plays sound, and kept for the browser's life.
	/ utility audio\.mojom\.AudioService$/,
	// Started by the first page that asks for a camera, and kept for the next.
	/ utility video_capture\.mojom\.VideoCaptureService$/,
]

/** Bark's helper processes: every process the run's process started, and theirs. */
const helpersOf = (pid: number | undefined) =>
	pid === undefined
		? []
		: descendants(
				readProcesses(
					execFileSync("/bin/ps", ["-A", "-o", "pid=,ppid=,args="], {
						encoding: "utf8",
						// Every process's whole command line: far past the default 1 MB on a busy Mac.
						maxBuffer: 64 * 1024 * 1024,
					}),
				),
				pid,
			)

/** What the run reports of its stalls when its checks end (`reportChecked`). */
const Checked = Schema.Struct({
	checked: Schema.Record(
		Schema.String,
		Schema.Struct({ longestMs: Schema.Finite, noticed: Schema.Finite }),
	),
})
const readChecked = Schema.decodeUnknownOption(Checked)

/** Waits `ms`, or less once `cancel` is called: a timer left running would hold the launcher open. */
const sleep = (ms: number) => {
	let timer: ReturnType<typeof setTimeout> | undefined
	const done = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, ms)
	})
	return { done, cancel: () => clearTimeout(timer) }
}

/** Races `closed` with a wait of `ms`: whether the process closed first. The wait is cleared either way. */
const closesWithin = async (closed: Promise<unknown>, ms: number) => {
	const wait = sleep(ms)
	const first = await Promise.race([closed.then(() => true), wait.done.then(() => false)])
	wait.cancel()
	return first
}

/** One smoke run: whether it passed. */
const run = async (engine: Engine) => {
	const address = await serveCheck(true)
	// Stopped while the check site started: no process is made that nothing would stop.
	if (stopping) return false
	const profile = mkdtempSync(join(tmpdir(), `bark-rune-${engine}-`))
	// What the Electron Bark left, whose sign-in the run brings over (`checkElectronSignIns`).
	writeElectronFixture(profile)
	// An extension with a popup, opened from its button (`checkExtensionPopup`).
	writeExtensionFixture(profile)
	console.log(`[${engine}] Starting Bark Rune`)
	// The shell as it ships, compiled ahead of time (`scripts/rune.ts`), with a channel for the check site.
	const shell = join(import.meta.dirname, process.platform === "win32" ? "smoke-main.exe" : "smoke-main")
	const started = Date.now()
	const child = spawn(shell, [], {
		stdio: ["pipe", "pipe", "pipe", "ipc"],
		env: {
			...process.env,
			BARK_ENGINE: engine,
			BARK_PROFILE_DIR: profile,
			BARK_TELEMETRY: "0",
			BARK_CONTROL: "0",
			BARK_EXTENSIONS: "",
			BARK_TRIAL_SMOKE: "1",
			BARK_RUNE_INPUT: input,
			// Headless unless the build script was asked to show it (`scripts/rune.ts`).
			BARK_HEADLESS: process.env.BARK_HEADLESS === "0" ? "0" : "1",
			// Clear Key, which every Chromium has, watched as Widevine is, so the check site's player can fail
			// on purpose and move its site to WebKit (`checkWidevineHandoff`).
			BARK_WIDEVINE_KEY_SYSTEMS: "org.w3.clearkey",
		},
	})
	children.add(child)
	const lines: Array<string> = []
	mark(child.stdout, engine, process.stdout, lines)
	mark(child.stderr, engine, process.stderr, lines)
	const closed = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
		child.once("close", (code, signal) => resolve({ code, signal })),
	)
	let exited = false
	void closed.then(() => {
		exited = true
	})
	/** Every process seen under the run, for the crash reports of those that are gone. */
	const seen = new Set<number>()
	const countHelpers = () => {
		const helpers = helpersOf(child.pid)
		for (const each of helpers) seen.add(each.pid)
		return helpers
			.map((each) => each.name)
			.filter((name) => !LASTING_HELPERS.some((lasting) => lasting.test(name)))
	}
	let ready = false
	let helpersBefore: ReadonlyArray<string> | undefined
	let checked: Readonly<Record<string, Stalls>> | undefined
	let ended: (() => void) | undefined
	const end = new Promise<void>((resolve) => {
		ended = resolve
	})
	// BOUNDARY: accept a readiness signal, and the checks' start and end, from the browser process.
	child.on("message", (value: unknown) => {
		if (value === "ready" && !ready) {
			ready = true
			child.send(address)
		} else if (value === "checking") {
			helpersBefore = countHelpers()
			// The checks wait for the count, so no page of theirs is counted as one Bark started with.
			child.send("counted")
		} else
			Option.map(readChecked(value), (each) => {
				checked = each.checked
				ended?.()
			})
	})
	child.on("error", (error) => console.error(`[${engine}] Bark Rune`, error))
	// A fuzz run (`fuzz.ts`) has no checks to end: it passes if it quits by itself with nothing crashed.
	if (fuzzing) {
		const { code } = await closed
		children.delete(child)
		rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
		// A helper of Chromium's may crash without stopping the run.
		const crashes = crashReportsSince(started, child.pid)
		if (crashes.length > 0) {
			console.error(`[${engine}] Crash reports were written during the run:`, crashes.join(", "))
			return false
		}
		if (code === 0 || stopping) return code === 0
		console.error(`[${engine}] Bark Rune stopped unexpectedly`)
		return false
	}
	// The checks end, or the run goes first.
	await Promise.race([end, closed])
	const aliveAtEnd = checked !== undefined && !exited
	let helpers: Observed["helpers"]
	let quitMs: number | undefined
	// The checks' tabs are closed: their helpers have this long to go, unless Bark goes first.
	const goneBeforeQuit = !aliveAtEnd || (await closesWithin(closed, budgets.helpersSettleMs))
	if (!goneBeforeQuit) {
		const after = countHelpers()
		helpers =
			helpersBefore === undefined
				? undefined
				: { before: helpersBefore, after: withoutSpareRenderer(helpersBefore, after) }
		const asked = performance.now()
		child.send("quit")
		if (await closesWithin(closed, budgets.quitMs)) quitMs = Math.round(performance.now() - asked)
		else {
			// A hung quit is ended with everything under it, which would otherwise outlive the trial.
			for (const each of helpersOf(child.pid)) {
				try {
					process.kill(each.pid, "SIGKILL")
				} catch {
					// Gone meanwhile.
				}
			}
			child.kill("SIGKILL")
		}
	}
	const exit = await closed
	children.delete(child)
	rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
	if (stopping) return false
	if (!aliveAtEnd) console.error(`[${engine}] Bark Rune stopped unexpectedly`)
	const observed: Observed = {
		aliveAtEnd,
		goneBeforeQuit,
		crashReports: crashReportsSince(started, child.pid, seen),
		faults: faultLines(lines, KNOWN_LINES),
		stalls: checked ?? {},
		helpers,
		quitMs,
		exit,
	}
	const { failures, said } = judge(observed, budgets)
	const stalls = Object.entries(observed.stalls)
		.map(([thread, each]) => `${thread} ${each.longestMs} ms at most, ${each.noticed} over 250 ms`)
		.join("; ")
	console.log(
		`[${engine}] Invariants: stalls ${stalls}; helpers ${helpers?.before.length} then ${helpers?.after.length};` +
			(quitMs === undefined ? " no quit in time" : ` quit in ${quitMs} ms`),
	)
	for (const each of said) console.log(`[${engine}] Over budget (reported only): ${each}`)
	for (const each of failures) console.error(`[${engine}] Invariant broken: ${each}`)
	return failures.length === 0
}

/** A fuzz run's minutes (`fuzz.ts`), on top of the first launch each engine's run makes. */
const fuzzMinutes = Number(process.env.BARK_FUZZ_MINUTES ?? 0) || 0
const fuzzing = process.env.BARK_FUZZ_SEED !== undefined
// Each engine runs every check in about a minute here and up to three on a release runner, slower than the PR's.
const limit = (150_000 + fuzzMinutes * 60_000 + budgets.helpersSettleMs + budgets.quitMs) * engines.length
setTimeout(() => {
	console.error("Engine trial timed out")
	stop()
}, limit).unref()

const passed: Array<boolean> = []
for (const engine of engines) {
	// A run stopped or timed out ends the trial: the next engine's run is not started.
	if (stopping) break
	passed.push(await run(engine))
}
if (stopping || passed.length < engines.length || passed.includes(false)) process.exitCode = 1
else console.log("Smoke passed in", engines.join(" and "))
