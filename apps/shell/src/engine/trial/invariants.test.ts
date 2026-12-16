import { describe, expect, it } from "vitest"
import { Effect, Fiber } from "effect"
import { TestClock } from "effect/testing"
import {
	DEFAULT_BUDGETS,
	type Observed,
	descendants,
	faultLines,
	judge,
	readBudgets,
	readProcesses,
	watchLateness,
	watchStalls,
	withoutSpareRenderer,
} from "./invariants.ts"

/** `count` helpers: a GPU process and renderers. */
const helpers = (count: number, ...more: ReadonlyArray<string>) => [
	"Bark Helper (GPU)",
	...Array.from({ length: count - 1 }, () => "Bark Helper (Renderer)"),
	...more,
]

const clean: Observed = {
	aliveAtEnd: true,
	goneBeforeQuit: false,
	crashReports: [],
	faults: [],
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
				faults: ["[chromium] fault: the sidebar's links disagree"],
				helpers: { before: helpers(6), after: helpers(6, "Bark Helper (Renderer)", "Bark Helper") },
				exit: { code: null, signal: "SIGKILL" },
			},
			DEFAULT_BUDGETS,
		)
		expect(failures).toEqual([
			"New crash report: smoke-main-2026-12-16-101010.ips",
			"Fault in the log: [chromium] fault: the sidebar's links disagree",
			"8 helper processes 5000 ms after the tabs closed, 6 at the start: Bark Helper (Renderer), Bark Helper",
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

	it("fails a quit that never ended in time", () => {
		expect(judge({ ...clean, quitMs: undefined }, DEFAULT_BUDGETS).failures).toEqual([
			"Bark did not quit within 20000 ms",
		])
	})

	it("fails a stall past its budget, or only says so when budgets are reported", () => {
		const stalled = { ...clean, stalls: { "native thread": { longestMs: 2400, noticed: 3 } } }
		const message = "The native thread stalled for 2400 ms, past its 1500 ms budget"
		expect(judge(stalled, DEFAULT_BUDGETS)).toEqual({ failures: [message], said: [] })
		expect(judge(stalled, { ...DEFAULT_BUDGETS, reportOnly: true })).toEqual({
			failures: [],
			said: [message],
		})
	})

	it("lets a run keep as many more helpers as its budget allows", () => {
		const kept = { ...clean, helpers: { before: helpers(6), after: helpers(7) } }
		expect(judge(kept, DEFAULT_BUDGETS).failures).toHaveLength(1)
		expect(judge(kept, { ...DEFAULT_BUDGETS, extraHelpers: 1 }).failures).toEqual([])
	})
})

describe("readBudgets", () => {
	it("takes each budget from the environment, and the default for one not set", () => {
		expect(readBudgets({ BARK_TRIAL_STALL_MS: "3000", BARK_TRIAL_BUDGETS: "report" })).toEqual({
			...DEFAULT_BUDGETS,
			longestStallMs: 3000,
			reportOnly: true,
		})
	})

	it("refuses a budget that is not a whole number", () => {
		expect(() => readBudgets({ BARK_TRIAL_QUIT_MS: "20s" })).toThrow("BARK_TRIAL_QUIT_MS is 20s")
	})
})

describe("faultLines", () => {
	it("finds fault and error lines, except those allowed", () => {
		const lines = [
			"[webkit] Find counted 4 matches",
			"[webkit] fault: a profile file could not be written",
			"[chromium] Bark's browser failed Error: boom",
			"[chromium] ERROR:gpu_init.cc(1) a known line",
			"[chromium] An errorless line",
		]
		expect(faultLines(lines, [/ERROR:gpu_init/])).toEqual([
			"[webkit] fault: a profile file could not be written",
			"[chromium] Bark's browser failed Error: boom",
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

describe("withoutSpareRenderer", () => {
	it("leaves out the one renderer Chromium keeps warm, and no more", () => {
		const before = ["bark-rune gpu-process", "bark-rune renderer"]
		const spare = [...before, "bark-rune renderer"]
		expect(withoutSpareRenderer(before, spare)).toEqual(before)
		expect(withoutSpareRenderer(before, [...spare, "bark-rune renderer"])).toEqual(spare)
		expect(withoutSpareRenderer(before, [...before, "bark-rune utility"])).toEqual([
			...before,
			"bark-rune utility",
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
