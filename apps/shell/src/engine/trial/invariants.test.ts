import { describe, expect, it } from "vitest"
import { Effect, Fiber } from "effect"
import { TestClock } from "effect/testing"
import {
	activationsIn,
	DEFAULT_BUDGETS,
	type Observed,
	descendants,
	faultLines,
	helpersUnder,
	intrudersIn,
	leftover,
	judge,
	readBudgets,
	readProcesses,
	watchLateness,
	watchStalls,
} from "./invariants.ts"

/** `count` helpers: a GPU process and renderers. */
const helpers = (count: number, ...more: ReadonlyArray<string>) => [
	"bark-rune gpu-process",
	...Array.from({ length: count - 1 }, () => "bark-rune renderer"),
	...more,
]

const clean: Observed = {
	aliveAtEnd: true,
	goneBeforeQuit: false,
	crashReports: [],
	faults: [],
	activations: 0,
	intruders: [],
	stalls: { "shell's thread": { longestMs: 120, noticed: 0 } },
	helpers: { before: helpers(6), after: helpers(6) },
	quitMs: 1800,
	exit: { code: 0, signal: null },
}

describe("judge", () => {
	it("passes a run that ended as it started", () => {
		expect(judge(clean, DEFAULT_BUDGETS)).toEqual({ failures: [], said: [] })
	})

	it("fails a run that crashed, logged a fault, kept its helpers or did not quit cleanly", () => {
		const { failures } = judge(
			{
				...clean,
				crashReports: ["smoke-main-2026-12-16-101010.ips"],
				faults: ["fault: the sidebar's links disagree"],
				helpers: {
					before: helpers(6),
					after: helpers(6, "bark-rune renderer", "bark-rune renderer", "bark-rune utility"),
				},
				exit: { code: null, signal: "SIGKILL" },
			},
			DEFAULT_BUDGETS,
		)
		expect(failures).toEqual([
			"New crash report: smoke-main-2026-12-16-101010.ips",
			"Fault in the log: fault: the sidebar's links disagree",
			"Helper processes left 5000 ms after the tabs closed: 7 bark-rune renderer (5 at the start), " +
				"1 bark-rune utility (0 at the start)",
			"Bark quit with code null and signal SIGKILL",
		])
	})

	it("fails a run gone before it was asked to quit with how it went, and judges no quit it never had", () => {
		const gone = {
			...clean,
			helpers: undefined,
			quitMs: undefined,
			exit: { code: null, signal: "SIGSEGV" },
		}
		expect(
			[
				{ ...gone, aliveAtEnd: false, goneBeforeQuit: true },
				{ ...gone, goneBeforeQuit: true },
			].map((observed) => judge(observed, DEFAULT_BUDGETS).failures),
		).toEqual([
			["Bark was gone before its checks ended, with code null and signal SIGSEGV"],
			["Bark was gone while its helpers settled, with code null and signal SIGSEGV"],
		])
	})

	it("fails a headless run that was made the active app, by what it said", () => {
		const activations = activationsIn([
			"A page asking for the camera was asked about in Bark's prompt, and refused",
			"Headless: Bark was made the active app; giving it back",
			"0   libBarkNative.dylib  BarkHost.installHeadless",
			"The page's right-click menu went unchecked: Bark is not the active app",
		])
		expect(judge({ ...clean, activations }, DEFAULT_BUDGETS).failures).toEqual([
			"A headless Bark was made the active app, 1 time(s): its log has the stack of each",
		])
	})

	it("fails a headless run that put up a window a person could see, or one that waits on them", () => {
		const intruders = intrudersIn([
			"Headless: an app-modal window nobody can answer came up: _NSAlertPanel, made by",
			"0   libBarkNative.dylib  BarkHost.made",
			"Headless: a window a person could see or click came up: NSPanel, made by",
			"Headless: not opening mailto:someone@example.com",
		])
		expect(judge({ ...clean, intruders }, DEFAULT_BUDGETS).failures).toEqual([
			"In a headless run an app-modal window nobody can answer came up: _NSAlertPanel: its log has the stack that made it",
			"In a headless run a window a person could see or click came up: NSPanel: its log has the stack that made it",
		])
	})

	it("fails a quit that never ended in time", () => {
		expect(judge({ ...clean, quitMs: undefined }, DEFAULT_BUDGETS).failures).toEqual([
			"Bark did not quit within 20000 ms",
		])
	})

	it("says a stall past its budget, and fails it only when budgets are strict", () => {
		const stalled = { ...clean, stalls: { "native thread": { longestMs: 2400, noticed: 3 } } }
		const message = "The native thread stalled for 2400 ms, past its 1500 ms budget"
		expect(judge(stalled, DEFAULT_BUDGETS)).toEqual({ failures: [], said: [message] })
		expect(judge(stalled, { ...DEFAULT_BUDGETS, reportOnly: false })).toEqual({
			failures: [message],
			said: [],
		})
	})

	it("lets a run keep as many more helpers of a kind as its budget allows", () => {
		const kept = { ...clean, helpers: { before: helpers(6), after: helpers(6, "bark-rune utility") } }
		expect(judge(kept, DEFAULT_BUDGETS).failures).toHaveLength(1)
		expect(judge(kept, { ...DEFAULT_BUDGETS, extraHelpers: 1 }).failures).toEqual([])
	})
})

describe("readBudgets", () => {
	it("takes each budget from the environment, and the default for one not set", () => {
		expect(readBudgets({ BARK_TRIAL_STALL_MS: "3000" })).toEqual({
			...DEFAULT_BUDGETS,
			longestStallMs: 3000,
		})
		expect(readBudgets({ BARK_TRIAL_BUDGETS: "strict" }).reportOnly).toBe(false)
	})

	it("refuses a budget that is not a whole number", () => {
		expect(() => readBudgets({ BARK_TRIAL_QUIT_MS: "20s" })).toThrow("BARK_TRIAL_QUIT_MS is 20s")
	})
})

describe("faultLines", () => {
	it("fails a forced Chromium shutdown even when the process exits with code zero", () => {
		const lines = [
			"Chromium's shutdown took over 5000 ms: Bark ends without it",
			"Chromium's pages did not close as Bark quit: it ends without shutting Chromium down",
		]
		expect(faultLines(lines, [])).toEqual(lines)
	})

	it("finds what Chromium, Bark's logger and a runtime say went wrong, except what is allowed", () => {
		const lines = [
			"Find counted 4 matches",
			"[30089:103706:1216/153518.540711:ERROR:base/process/process_mac.cc:45] task_policy_set",
			"[30089:103706:1216/153518.540711:ERROR:gpu/gpu_init.cc(1)] a known line",
			"[30089:103706:1216/153518.540711:FATAL:content/browser.cc(9)] Check failed",
			"[15:37:27.179] ERROR (#9): Bark's browser failed Error: boom",
			"[15:37:27.180] INFO (#9): no error here, and no fault either",
			"TypeError: undefined is not an object",
			"Fatal error: Unexpectedly found nil",
			"WebKit has no _isPlayingAudio on this system: what Bark uses it for is off",
			"A page titled Error: 404 loaded",
		]
		expect(faultLines(lines, [/ERROR:gpu\/gpu_init/])).toEqual([
			"[30089:103706:1216/153518.540711:ERROR:base/process/process_mac.cc:45] task_policy_set",
			"[30089:103706:1216/153518.540711:FATAL:content/browser.cc(9)] Check failed",
			"[15:37:27.179] ERROR (#9): Bark's browser failed Error: boom",
			"TypeError: undefined is not an object",
			"Fatal error: Unexpectedly found nil",
			"WebKit has no _isPlayingAudio on this system: what Bark uses it for is off",
		])
	})
})

describe("descendants", () => {
	it("counts the processes a process started, and theirs, and no others", () => {
		const ps = readProcesses(
			[
				"  100     1 /bin/zsh",
				"  200   100 /tmp/dist/rune/smoke-main",
				"  300   200 /tmp/dist/rune/release/bark-rune",
				"  301   300 /tmp/dist/rune/release/bark-rune --type=gpu-process --lang=en",
				"  302   300 /tmp/Bark Helper (Renderer).app/Contents/MacOS/Bark Helper (Renderer) --type=renderer",
				"  303   300 /tmp/dist/rune/release/bark-rune --type=utility --utility-sub-type=audio.mojom.AudioService",
				"  400     1 /System/Library/WebKit.framework/com.apple.WebKit.WebContent",
			].join("\n"),
		)
		expect(descendants(ps, 200).map((each) => each.name)).toEqual([
			"bark-rune",
			"bark-rune gpu-process",
			"Bark Helper (Renderer) renderer",
			"bark-rune utility audio.mojom.AudioService",
		])
	})
})

describe("helpersUnder", () => {
	it("takes WebKit's services working for the run, by the process responsible for them, and no others", () => {
		const ps = readProcesses(
			[
				"  100     1 /usr/local/bin/bun dist/rune/smoke-launcher.js",
				"  200   100 /tmp/dist/rune/smoke-main",
				"  300   200 /tmp/dist/rune/release/bark-rune",
				"  301   300 /tmp/dist/rune/release/bark-rune --type=gpu-process",
				"  400     1 /System/Library/WebKit.framework/XPCServices/com.apple.WebKit.WebContent",
				"  401     1 /System/Library/WebKit.framework/XPCServices/com.apple.WebKit.Networking",
				"  402     1 /System/Library/Frameworks/Metal.framework/XPCServices/MTLCompilerService",
				"  500     1 /System/Library/WebKit.framework/XPCServices/com.apple.WebKit.WebContent",
			].join("\n"),
		)
		// Bark answers for its own; another app's web content to that app, and Metal's compiler is macOS's.
		const responsible = new Map([
			[400, 300],
			[401, 300],
			[402, 300],
			[500, 900],
		])
		expect(helpersUnder(ps, 200, (pid) => responsible.get(pid)).map((each) => each.name)).toEqual([
			"bark-rune",
			"bark-rune gpu-process",
			"com.apple.WebKit.WebContent",
			"com.apple.WebKit.Networking",
		])
	})
})

describe("leftover", () => {
	it("compares each kind of helper, allowing one spare renderer or web content process", () => {
		const before = ["bark-rune gpu-process", "bark-rune renderer", "com.apple.WebKit.WebContent"]
		expect(leftover(before, [...before, "bark-rune renderer", "com.apple.WebKit.WebContent"])).toEqual([])
		expect(leftover(before, [...before, "bark-rune renderer", "bark-rune renderer"])).toEqual([
			{ kind: "bark-rune renderer", before: 1, after: 3 },
		])
		// As many as at the start, but a renderer gone and a GPU process more: the GPU process is left.
		expect(
			leftover(before, [
				"bark-rune gpu-process",
				"bark-rune gpu-process",
				"com.apple.WebKit.WebContent",
			]),
		).toEqual([{ kind: "bark-rune gpu-process", before: 1, after: 2 }])
		expect(leftover(before, [...before, "com.apple.WebKit.Networking"])).toEqual([
			{ kind: "com.apple.WebKit.Networking", before: 0, after: 1 },
		])
	})
})

describe("watchStalls", () => {
	it("counts how long the thread was kept from answering, on the test's clock", () =>
		Effect.runPromise(
			Effect.scoped(
				Effect.gen(function* () {
					let held = 0
					// The probe answers once the clock has moved as far as the thread is held.
					const probe = Effect.suspend(() => (held > 0 ? Effect.sleep(held) : Effect.void))
					const watch = yield* watchStalls(probe, { everyMs: 100 })
					yield* TestClock.adjust(300)
					held = 800
					const late = yield* Effect.forkChild(TestClock.adjust(1000))
					yield* Fiber.join(late)
					held = 0
					yield* TestClock.adjust(300)
					const stalls = yield* watch.read
					// One wait of 800 ms, counted once.
					expect(stalls).toEqual({ longestMs: 800, noticed: 1 })
					yield* watch.stop
				}),
			).pipe(Effect.provide(TestClock.layer())),
		))

	it("counts a timer that fires late as the thread's stall, and one on time as none", () =>
		Effect.runPromise(
			Effect.scoped(
				Effect.gen(function* () {
					const watch = yield* watchLateness(100)
					yield* TestClock.adjust(1000)
					expect(yield* watch.read).toEqual({ longestMs: 0, noticed: 0 })
					yield* watch.stop
				}),
			).pipe(Effect.provide(TestClock.layer())),
		))
})
