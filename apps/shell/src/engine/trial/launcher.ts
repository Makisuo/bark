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
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs"
import { dlopen, FFIType } from "bun:ffi"
import { Option, Schema } from "effect"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import type { Readable } from "node:stream"
import { serveCheck } from "./check.ts"
import { writeElectronFixture } from "./electron-fixture.ts"
import { writeExtensionFixture, writePanelFixture } from "./extension-fixture.ts"
import { enginesFor, smokeOptions } from "./smoke-options.ts"
import {
	activationsIn,
	type Budgets,
	disturbances,
	faultLines,
	helpersUnder,
	intrudersIn,
	judge,
	kindsOf,
	leftover,
	type Observed,
	readBudgets,
	readProcesses,
	type Stalls,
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
/** Some of the checks alone (`--only`), on the engines that have them. */
const some = smokeOptions(process.env)
const wanted = built.filter((engine) => asked === undefined || asked.includes(engine))
const engines = some === undefined ? wanted : enginesFor(wanted, some)
if (engines.length === 0)
	throw new Error(
		"No engine to run: BARK_SMOKE_ENGINES is " +
			process.env.BARK_SMOKE_ENGINES +
			(some === undefined ? "" : ", and --only " + [...some.only].join(",")),
	)
/** How the run's input reaches Rune: replayed offscreen unless `BARK_RUNE_INPUT=appkit`. */
const input = process.env.BARK_RUNE_INPUT === "appkit" ? "appkit" : "offscreen"
const children = new Set<ReturnType<typeof spawn>>()
/** Whether the trial is stopping (a signal, or its time ran out): it fails, and starts no other run. */
let stopping = false
const stop = () => {
	stopping = true
	process.exitCode = 1
	for (const child of children) child.kill()
	// One that cannot quit, as when a window nobody can answer holds its main thread, is ended, so what it
	// said is still judged. The timer holds nothing open: a run still going does.
	setTimeout(() => children.forEach(endAll), budgets.quitMs).unref()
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
const budgets: Budgets = (() => {
	const read = readBudgets(process.env)
	// A check's last helpers have the rest of a whole run to go in. One made alone waits for them, such as
	// the process WebKit keeps a while for a Service Worker: no longer than they take.
	return some === undefined ? read : { ...read, helpersSettleMs: Math.max(read.helpersSettleMs, 30_000) }
})()

/**
 * Lines with `error` in them that say nothing is wrong, each with why. Chromium logs these itself on every
 * run; anything else of Chromium's, and any line of Bark's, fails the run.
 */
const KNOWN_LINES: ReadonlyArray<RegExp> = [
	// The sandbox asks to be a background process, which a bundled app's helper may not be.
	/:ERROR:sandbox\/mac\/system_services\.cc\(?\d*\)?:?\d*\] SetApplicationIsDaemon/,
	// Chromium lowering a background helper's priority, which macOS refuses a process it did not launch.
	/:ERROR:base\/process\/process_mac\.cc\(?\d*\)?:?\d*\] task_policy_set TASK_(CATEGORY|SUPPRESSION)_POLICY/,
	// Chromium handing a helper its ports once that helper has gone already (`MACH_SEND_INVALID_DEST`): one
	// that ends as its page closes. A helper that never came fails the checks of what it was for.
	/:ERROR:base\/apple\/mach_port_rendezvous\.cc\(?\d*\)?:?\d*\] mach_msg send: \(ipc\/send\) invalid destination port \(0x10000003\)/,
	// Chrome's in-product help, which CEF's browser never initialises.
	/:ERROR:chrome\/browser\/ui\/views\/user_education\/.*IPH will not be shown/,
	// Chromium's on-device AI service, which it starts by itself a few minutes in to rate the Mac (no page
	// asks for it, and Bark downloads no model): on a Mac with no GPU it can use, as CI's, it says so.
	/:ERROR:services\/on_device_model\/ml\/gpu_blocklist\.cc\(?\d*\)?:?\d*\] Unable to get gpu adapter/,
	/:ERROR:services\/on_device_model\/public\/cpp\/service_client\.cc\(?\d*\)?:?\d*\] Unexpected on_device_model service disconnect; reason: \d+, description: Error loading backend/,
	// The renderer the crash check ends itself, as it is asked to (`chrome://kill`, `trial/pages.ts`).
	/:ERROR:third_party\/blink\/common\/chrome_debug_urls\.cc\(?\d*\)?:?\d*\] Intentionally terminating current process because user navigated to chrome:\/\/kill\//,
	// An unsigned workspace run has no provisioning profile or keychain-access-groups entitlement; signed
	// Bark.app carries S6GNBR7Z39.dev.bark.browser.webauthn (`scripts/pack-rune.sh`).
	/:ERROR:components\/device_event_log\/device_event_log_impl\.cc\(?\d*\)?:?\d*\].*touch_id_context\.mm:\d+ Touch ID authenticator unavailable because keychain-access-group entitlement is missing or incorrect\. Expected value: S6GNBR7Z39\.dev\.bark\.browser\.webauthn/,
]

/**
 * The services a page starts and its engine keeps for the next, not for the page: they are left out of
 * the helpers counted, each with why.
 */
const LASTING_HELPERS: ReadonlyArray<RegExp> = [
	// Started by the first page that plays sound, and kept for the browser's life.
	/ utility audio\.mojom\.AudioService$/,
	// Started by the first page that asks for a camera, and kept for the next.
	/ utility video_capture\.mojom\.VideoCaptureService$/,
	// Started by Chromium itself a few minutes in, to rate the Mac for on-device AI, and kept until idle.
	/ utility on_device_model\.mojom\.OnDeviceModelService$/,
	// WebKit's one networking and one GPU process, started by the first page that needs them (the Widevine
	// handoff's, in a Chromium run) and kept for the app's life. Its web content processes are counted.
	/^com\.apple\.WebKit\.(Networking|GPU)$/,
]

/**
 * The process macOS holds responsible for `pid`: for an XPC service such as WebKit's web content process,
 * the app it works for, though its parent is launchd. Undefined off macOS, or when macOS does not say.
 */
const responsibleOf: (pid: number) => number | undefined = (() => {
	if (process.platform !== "darwin") return () => undefined
	const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
		responsibility_get_pid_responsible_for_pid: { args: [FFIType.i32], returns: FFIType.i32 },
	})
	return (pid) => {
		const responsible = symbols.responsibility_get_pid_responsible_for_pid(pid)
		return responsible > 0 ? responsible : undefined
	}
})()

/** Whether this system lists its processes as `helpersOf` reads them: macOS and Linux do, Windows does not. */
const canListProcesses = existsSync("/bin/ps")

/**
 * Bark's helper processes: every process the run's process started, and theirs, with the services macOS
 * started for them (`helpersUnder`). None where the processes cannot be listed.
 */
const helpersOf = (pid: number | undefined) =>
	pid === undefined || !canListProcesses
		? []
		: helpersUnder(
				readProcesses(
					execFileSync("/bin/ps", ["-A", "-o", "pid=,ppid=,args="], {
						encoding: "utf8",
						// Every process's whole command line: far past the default 1 MB on a busy Mac.
						maxBuffer: 64 * 1024 * 1024,
					}),
				),
				pid,
				responsibleOf,
			)

/** Whether two counts of helpers have as many of each kind. */
const sameKinds = (one: ReadonlyArray<string>, other: ReadonlyArray<string>) => {
	const left = kindsOf(one)
	const right = kindsOf(other)
	return left.size === right.size && [...left].every(([kind, count]) => right.get(kind) === count)
}

/** How often the helpers are counted while they settle. */
const COUNT_EVERY_MS = 250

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

/** Ends a run that will not quit, with everything under it, which would otherwise outlive the trial. */
const endAll = (child: ReturnType<typeof spawn>) => {
	for (const each of helpersOf(child.pid)) {
		try {
			process.kill(each.pid, "SIGKILL")
		} catch {
			// Gone meanwhile.
		}
	}
	child.kill("SIGKILL")
}

/** One smoke run: whether it passed. */
const run = async (engine: Engine) => {
	const address = await serveCheck(true)
	// Stopped while the check site started: no process is made that nothing would stop.
	if (stopping) return false
	// By its real path (macOS's `/var` is a link): Chromium refuses a profile that is not under its root.
	const profile = realpathSync.native(mkdtempSync(join(tmpdir(), `bark-rune-${engine}-`)))
	// What the Electron Bark left, whose sign-in the run brings over (`checkElectronSignIns`).
	writeElectronFixture(profile)
	// An extension with a popup, opened from its button (`checkExtensionPopup`).
	writeExtensionFixture(profile)
	// And one with a side panel (`checkExtensionSidePanel`).
	writePanelFixture(profile)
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
			// Bark as its own app, as from the Finder (`OwnApp.swift`): WebKit's processes then answer to it,
			// and the camera is asked of it, not of the app this run was started from.
			BARK_OWN_APP: "1",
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
	/**
	 * Counts the helpers every `COUNT_EVERY_MS` until `settled` says the count has settled, `ms` pass, or the
	 * run closes: the last count, or undefined if the run closed. The helpers are other processes, which
	 * start and stop on their own time, so this is the one place a check waits on the clock: it waits no
	 * longer than they take, and only the budget bounds it (`docs/testing.md`, "Waiting on processes").
	 */
	const countUntil = async (
		settled: (now: ReadonlyArray<string>, last: ReadonlyArray<string> | undefined) => boolean,
		ms: number,
	) => {
		const deadline = performance.now() + ms
		let last: ReadonlyArray<string> | undefined
		for (;;) {
			if (exited) return undefined
			const now = countHelpers()
			if (settled(now, last) || performance.now() >= deadline) return now
			last = now
			if (await closesWithin(closed, COUNT_EVERY_MS)) return undefined
		}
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
			// The count Bark started with, once it holds still: a helper still starting is not one left over.
			// The checks wait for it, so no page of theirs is counted as one Bark started with.
			void countUntil(
				(now, last) => last !== undefined && sameKinds(now, last),
				budgets.helpersSettleMs,
			).then((count) => {
				helpersBefore = count
				if (!exited) child.send("counted")
			})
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
	// The checks' tabs are closed: their helpers have until the budget to go, unless Bark goes first.
	const before = helpersBefore
	const after = !aliveAtEnd
		? undefined
		: await countUntil(
				(now) => before === undefined || leftover(before, now, budgets.extraHelpers).length === 0,
				budgets.helpersSettleMs,
			)
	const goneBeforeQuit = !aliveAtEnd || after === undefined
	if (!goneBeforeQuit) {
		helpers = before === undefined ? undefined : { before, after }
		const asked = performance.now()
		child.send("quit")
		if (await closesWithin(closed, budgets.quitMs)) quitMs = Math.round(performance.now() - asked)
		else {
			endAll(child)
		}
	}
	const exit = await closed
	children.delete(child)
	rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
	const disturbed = { activations: activationsIn(lines), intruders: intrudersIn(lines) }
	if (stopping) {
		for (const each of disturbances(disturbed)) console.error(`[${engine}] Invariant broken: ${each}`)
		return false
	}
	if (!aliveAtEnd) console.error(`[${engine}] Bark Rune stopped unexpectedly`)
	const observed: Observed = {
		aliveAtEnd,
		goneBeforeQuit,
		crashReports: crashReportsSince(started, child.pid, seen),
		faults: faultLines(lines, KNOWN_LINES),
		...disturbed,
		stalls: checked ?? {},
		helpers,
		quitMs,
		exit,
	}
	const { failures, said } = judge(observed, budgets)
	const stalls = Object.entries(observed.stalls)
		.map(([thread, each]) => `${thread} ${each.longestMs} ms at most, ${each.noticed} over 250 ms`)
		.join("; ")
	const counted = (names: ReadonlyArray<string>) =>
		[...kindsOf(names)].map(([kind, count]) => `${count} ${kind}`).join(", ") || "none"
	console.log(
		`[${engine}] Invariants: stalls ${stalls}; ` +
			(helpers === undefined
				? "helpers not counted;"
				: `helpers ${counted(helpers.before)}, then ${counted(helpers.after)};`) +
			(quitMs === undefined ? " no quit in time" : ` quit in ${quitMs} ms`),
	)
	for (const each of said) console.log(`[${engine}] Over budget (reported only): ${each}`)
	for (const each of failures) console.error(`[${engine}] Invariant broken: ${each}`)
	return failures.length === 0
}

/** A fuzz run's minutes (`fuzz.ts`), on top of the first launch each engine's run makes. */
const fuzzMinutes = Number(process.env.BARK_FUZZ_MINUTES ?? 0) || 0
const fuzzing = process.env.BARK_FUZZ_SEED !== undefined
/** How many runs each engine makes (`--times`), each a Bark of its own: a check may not start where it ended. */
const times = some?.times ?? 1
// Each engine runs every check in about a minute here and up to three on a release runner, slower than the PR's.
const limit =
	(150_000 + fuzzMinutes * 60_000 + budgets.helpersSettleMs + budgets.quitMs) * engines.length * times
setTimeout(() => {
	console.error("Engine trial timed out")
	stop()
}, limit).unref()

const passed: Array<boolean> = []
for (const engine of Array.from({ length: times }, () => engines).flat()) {
	// A run stopped or timed out ends the trial: the next engine's run is not started.
	if (stopping) break
	passed.push(await run(engine))
}
if (stopping || passed.length < engines.length * times || passed.includes(false)) process.exitCode = 1
if (some !== undefined)
	console.log(
		`Only ${[...some.only].join(", ")} in ${engines.join(" and ")}: ` +
			`${passed.filter(Boolean).length} of ${engines.length * times} runs passed (not the whole smoke run)`,
	)
else if (process.exitCode !== 1) console.log("Smoke passed in", engines.join(" and "))
