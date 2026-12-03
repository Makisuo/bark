/**
 * What a run's raw numbers come to. Pure, so it is tested without Bark.
 */
import { Option, Schema } from "effect"

/** The frame budget the benchmarks hold Bark to: one refresh of a 120 Hz display. */
export const FRAME_BUDGET_MS = 1000 / 120

/** The value at fraction `p` (0 to 1) of the sorted values, nearest rank; 0 for none. */
export const percentile = (sorted: ReadonlyArray<number>, p: number): number => {
	if (sorted.length === 0) return 0
	const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
	return sorted[rank] ?? 0
}

const ascending = (values: ReadonlyArray<number>) => [...values].sort((a, b) => a - b)

/** The display's refresh interval: the median gap between frames of an idle page. */
export const refreshInterval = (times: ReadonlyArray<number>): number =>
	percentile(ascending(gaps(times)), 0.5)

const gaps = (times: ReadonlyArray<number>) =>
	times.slice(1).map((time, index) => time - (times[index] ?? time))

export interface FrameStats {
	/** Frames drawn. */
	readonly frames: number
	/**
	 * Refreshes that went by without a frame: a gap of three refreshes is two dropped. A gap counts as
	 * that many refreshes rounded to the nearest, so a frame that comes a little late is not a drop.
	 */
	readonly dropped: number
	/** Gaps longer than one and a half refreshes: each is a hitch someone could see. */
	readonly janks: number
	readonly p50: number
	readonly p95: number
	readonly p99: number
	readonly max: number
}

/** The UI's frames, from the time of each one, on a display that refreshes every `interval` ms. */
export const frameStats = (times: ReadonlyArray<number>, interval: number): FrameStats => {
	const between = gaps(times)
	const sorted = ascending(between)
	return {
		frames: times.length,
		dropped: between.reduce((sum, gap) => sum + Math.max(0, Math.round(gap / interval) - 1), 0),
		janks: between.filter((gap) => gap > interval * 1.5).length,
		p50: percentile(sorted, 0.5),
		p95: percentile(sorted, 0.95),
		p99: percentile(sorted, 0.99),
		max: sorted.at(-1) ?? 0,
	}
}

export interface StallStats {
	/** Times the main process was busy for longer than a frame. */
	readonly overBudget: number
	/** The longest it was busy, in ms. */
	readonly max: number
	/** How long it was busy past a frame each time, added up, in ms. */
	readonly blocked: number
}

/** The main process's stalls, from how late each of its timers ran. */
export const stallStats = (stalls: ReadonlyArray<number>, budget = FRAME_BUDGET_MS): StallStats => {
	const over = stalls.filter((stall) => stall > budget)
	return {
		overBudget: over.length,
		max: stalls.reduce((max, stall) => Math.max(max, stall), 0),
		blocked: over.reduce((sum, stall) => sum + stall - budget, 0),
	}
}

export interface LatencyStats {
	readonly samples: number
	/** Steps that never got there within the wait. */
	readonly missed: number
	readonly p50: number
	readonly p95: number
	readonly max: number
}

/** How long steps took, in ms; `null` for a step that never got there. */
export const latencyStats = (samples: ReadonlyArray<number | null>): LatencyStats => {
	const sorted = ascending(samples.filter((sample) => sample !== null))
	return {
		samples: samples.length,
		missed: samples.length - sorted.length,
		p50: percentile(sorted, 0.5),
		p95: percentile(sorted, 0.95),
		max: sorted.at(-1) ?? 0,
	}
}

export interface CompositorStats {
	/** Frames the UI's compositor drew whole. */
	readonly presented: number
	/**
	 * Frames it drew without what its main thread had not finished in time: a scroll keeps moving, but a
	 * change the page made (a row selected, a list grown) shows a frame late.
	 */
	readonly partial: number
	/** Frames that should have been drawn and were not: what Chromium counts as dropped. */
	readonly dropped: number
}

/**
 * BOUNDARY: a trace's events as Chromium writes them. Only `PipelineReporter`'s are read: one per frame
 * of each compositor, with what became of the frame.
 */
const FrameReport = Schema.Struct({
	name: Schema.Literal("PipelineReporter"),
	ph: Schema.Literal("b"),
	pid: Schema.Finite,
	args: Schema.Struct({
		frame_reporter: Schema.Struct({ state: Schema.String, affects_smoothness: Schema.Boolean }),
	}),
})
const decodeFrameReport = Schema.decodeUnknownOption(FrameReport)
const TraceJson = Schema.fromJsonString(Schema.Struct({ traceEvents: Schema.Array(Schema.Unknown) }))
const decodeTrace = Schema.decodeUnknownOption(TraceJson)

/**
 * What became of the frames of the compositor in process `pid` over the trace, or none when the trace
 * does not read. Only frames that count towards smoothness are counted, as Chromium's own dropped-frames
 * metric does: a frame nothing wanted drawn is not a drop, and a UI at rest draws none.
 */
export const compositorStats = (trace: string, pid: number): Option.Option<CompositorStats> =>
	Option.map(decodeTrace(trace), ({ traceEvents }) => {
		const stats = { presented: 0, partial: 0, dropped: 0 }
		for (const event of traceEvents) {
			const report = decodeFrameReport(event)
			if (Option.isNone(report) || report.value.pid !== pid) continue
			const { state, affects_smoothness } = report.value.args.frame_reporter
			if (state === "STATE_PRESENTED_ALL") stats.presented++
			else if (affects_smoothness && state === "STATE_PRESENTED_PARTIAL") stats.partial++
			else if (affects_smoothness && state === "STATE_DROPPED") stats.dropped++
		}
		return stats
	})
