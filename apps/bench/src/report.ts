/**
 * A run's results as text: one table per scenario, a phase per row, and against a saved run when one is
 * given. The bar is 120 fps: no frame of the UI dropped (as Chromium counts them) and no main-process stall
 * longer than a frame.
 */
import { Schema } from "effect"
import type { PhaseResult, ScenarioResult } from "./scenarios.ts"
import { FRAME_BUDGET_MS } from "./stats.ts"

const Latency = Schema.Struct({
	samples: Schema.Finite,
	missed: Schema.Finite,
	p50: Schema.Finite,
	p95: Schema.Finite,
	max: Schema.Finite,
})

/** A saved run (`--out`), read back to compare with (`--baseline`). */
export const SavedRun = Schema.Struct({
	date: Schema.String,
	commit: Schema.String,
	results: Schema.Array(
		Schema.Struct({
			name: Schema.String,
			description: Schema.String,
			refreshMs: Schema.Finite,
			processes: Schema.Struct({ renderers: Schema.Finite, memoryMb: Schema.Finite }),
			notes: Schema.optionalKey(Schema.Record(Schema.String, Schema.Finite)),
			phases: Schema.Array(
				Schema.Struct({
					name: Schema.String,
					compositor: Schema.Struct({
						presented: Schema.Finite,
						partial: Schema.Finite,
						dropped: Schema.Finite,
					}),
					frames: Schema.Struct({
						frames: Schema.Finite,
						dropped: Schema.Finite,
						janks: Schema.Finite,
						p50: Schema.Finite,
						p95: Schema.Finite,
						p99: Schema.Finite,
						max: Schema.Finite,
					}),
					stalls: Schema.Struct({
						overBudget: Schema.Finite,
						max: Schema.Finite,
						blocked: Schema.Finite,
					}),
					latencies: Schema.Record(Schema.String, Latency),
					// Optional: runs saved before these were measured still compare.
					states: Schema.optionalKey(Schema.Struct({ sent: Schema.Finite, kb: Schema.Finite })),
				}),
			),
		}),
	),
})
export type SavedRun = typeof SavedRun.Type

/** Whether the phase held 120 fps: no frame dropped, and the main process never busy past a frame. */
export const passes = (phase: PhaseResult) => phase.compositor.dropped === 0 && phase.stalls.overBudget === 0

const ms = (value: number) => value.toFixed(1)

/** `now`, with how it moved from `before` when there is one: green-free, just the sign. */
const versus = (now: number, before: number | undefined, format: (value: number) => string = ms) =>
	before === undefined
		? format(now)
		: `${format(now)} (${now - before >= 0 ? "+" : ""}${format(now - before)})`

const pad = (rows: ReadonlyArray<ReadonlyArray<string>>) => {
	const widths = (rows[0] ?? []).map((_, column) =>
		Math.max(...rows.map((cells) => (cells[column] ?? "").length)),
	)
	return rows.map((cells) =>
		cells
			.map((cell, column) => cell.padEnd(widths[column] ?? 0))
			.join("  ")
			.trimEnd(),
	)
}

const count = (value: number) => value.toFixed(0)

/** The scenario's table: frames, stalls and latencies for each phase. */
export const formatScenario = (result: ScenarioResult, baseline?: SavedRun["results"][number]): string => {
	const before = (phase: PhaseResult) => baseline?.phases.find((each) => each.name === phase.name)
	const header = [
		"phase",
		"",
		"dropped",
		"late",
		"main missed",
		"main p99",
		"stalls",
		"stall max",
		"states",
		"state KB",
		"latency p50 / p95 / max",
	]
	const rows = result.phases.map((phase) => {
		const old = before(phase)
		const latencies = Object.entries(phase.latencies)
			.map(([kind, stats]) => {
				const missed = stats.missed > 0 ? `, ${stats.missed} missed` : ""
				return `${kind} ${ms(stats.p50)} / ${ms(stats.p95)} / ${ms(stats.max)}${missed}`
			})
			.join("; ")
		return [
			phase.name,
			passes(phase) ? "ok" : "FAIL",
			versus(phase.compositor.dropped, old?.compositor.dropped, count),
			versus(phase.compositor.partial, old?.compositor.partial, count),
			versus(phase.frames.dropped, old?.frames.dropped, count),
			versus(phase.frames.p99, old?.frames.p99),
			versus(phase.stalls.overBudget, old?.stalls.overBudget, count),
			versus(phase.stalls.max, old?.stalls.max),
			versus(phase.states.sent, old?.states?.sent, count),
			versus(phase.states.kb, old?.states?.kb, count),
			latencies,
		]
	})
	const refresh =
		result.refreshMs > FRAME_BUDGET_MS * 1.2 ? `, so 120 fps cannot be checked on this display` : ""
	return [
		`${result.name}: ${result.description}`,
		"  dropped: frames Chromium dropped; late: drawn without the UI's change, which shows a frame later;",
		"  main missed / p99: frames the UI's main thread missed, and its frame time; stalls: main process busy > 8.3 ms;",
		"  states: states the shell sent the UI; state KB: the last one's size as JSON",
		`  ${result.processes.renderers} renderers, ${result.processes.memoryMb} MB; the UI drew a frame every ${ms(result.refreshMs)} ms at rest${refresh}`,
		...Object.entries(result.notes).map(
			([key, value]) => `  ${key}: ${versus(value, baseline?.notes?.[key], (v) => v.toFixed(0))} ms`,
		),
		...pad([header, ...rows]).map((line) => `  ${line}`),
	].join("\n")
}
