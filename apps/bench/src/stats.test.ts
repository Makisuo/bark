import { Option } from "effect"
import { describe, expect, it } from "vitest"
import { processTree } from "./bark.ts"
import {
	compositorStats,
	frameStats,
	latencyStats,
	percentile,
	refreshInterval,
	stallStats,
} from "./stats.ts"

/** Frame times `interval` ms apart, with the gaps in `gaps` (in refreshes) where they are not one. */
const framesAt = (interval: number, gaps: ReadonlyArray<number>) =>
	gaps.reduce<Array<number>>((times, gap) => [...times, (times.at(-1) ?? 0) + gap * interval], [0])

describe("frameStats", () => {
	it("counts each refresh a gap went without a frame", () => {
		const stats = frameStats(framesAt(8.33, [1, 1, 3, 1, 2, 1]), 8.33)
		expect(stats.dropped).toBe(3)
		expect(stats.janks).toBe(2)
		expect(stats.max).toBeCloseTo(25, 0)
	})

	it("does not count a frame that comes a little late as dropped", () => {
		const times = [0, 8.3, 18, 25, 33.3]
		expect(frameStats(times, 8.33).dropped).toBe(0)
	})

	it("reads the refresh interval from an idle run of frames", () => {
		expect(refreshInterval(framesAt(8.33, [1, 1, 1, 4, 1]))).toBeCloseTo(8.33, 2)
		expect(refreshInterval(framesAt(16.67, [1, 1, 1]))).toBeCloseTo(16.67, 2)
	})
})

describe("stallStats", () => {
	it("counts only stalls longer than a frame, and how far past it they went", () => {
		const stats = stallStats([2, 9, 20, 4], 8)
		expect(stats).toEqual({ overBudget: 2, max: 20, blocked: 13 })
	})
})

describe("latencyStats", () => {
	it("leaves steps that never showed out of the percentiles and counts them", () => {
		const stats = latencyStats([10, null, 30, 20, null])
		expect(stats).toEqual({ samples: 5, missed: 2, p50: 20, p95: 30, max: 30 })
	})

	it("takes the nearest rank", () => {
		const sorted = Array.from({ length: 100 }, (_, index) => index + 1)
		expect(percentile(sorted, 0.95)).toBe(95)
		expect(percentile([], 0.5)).toBe(0)
	})
})

describe("compositorStats", () => {
	const report = (pid: number, state: string, smooth = true) => ({
		name: "PipelineReporter",
		ph: "b",
		pid,
		args: { frame_reporter: { state, affects_smoothness: smooth } },
	})

	it("counts the UI's frames by what became of them, leaving out other processes and the end of each", () => {
		const trace = JSON.stringify({
			traceEvents: [
				report(7, "STATE_PRESENTED_ALL"),
				report(7, "STATE_PRESENTED_ALL", false),
				report(7, "STATE_PRESENTED_PARTIAL"),
				report(7, "STATE_DROPPED"),
				report(7, "STATE_DROPPED", false),
				report(7, "STATE_NO_UPDATE_DESIRED"),
				report(8, "STATE_DROPPED"),
				{ ...report(7, "STATE_DROPPED"), ph: "e" },
				{ name: "RunTask", ph: "X", pid: 7, dur: 40 },
			],
		})
		expect(compositorStats(trace, 7)).toEqual(Option.some({ presented: 2, partial: 1, dropped: 1 }))
	})

	it("tells a trace that does not read from one with no frames in it", () => {
		expect(compositorStats("{", 7)).toEqual(Option.none())
		expect(compositorStats(JSON.stringify({ traceEvents: [] }), 7)).toEqual(
			Option.some({ presented: 0, partial: 0, dropped: 0 }),
		)
	})
})

describe("processTree", () => {
	it("adds up Bark's processes and its renderers, wherever they are in the listing", () => {
		const listing = [
			"  300   200  1024 /Electron Helper (Renderer) --type=renderer",
			"  100     1  2048 /Applications/Electron",
			"  200   100  1024 /Electron Helper --type=utility",
			"  400     1  9999 /something else --type=renderer",
			"  500   100  2048 /Electron Helper (Renderer) --type=renderer --foo",
		].join("\n")
		expect(processTree(listing, 100)).toEqual({ renderers: 2, memoryMb: 6 })
	})
})
