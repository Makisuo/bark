import { describe, expect, it } from "vitest"
import { quotesGlobs, type Run } from "../evals/case.ts"
import { type Score, table } from "../evals/report.ts"
import { readTranscript } from "../evals/transcript.ts"

const transcript = (output: string) =>
	[
		{
			type: "assistant",
			message: { content: [{ type: "tool_use", id: "a", name: "Bash", input: { command: "grep x" } }] },
		},
		{ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "a", content: output }] } },
		{ type: "result", result: "Done", num_turns: 2, duration_ms: 1500, usage: { output_tokens: 7 } },
	]
		.map((event) => JSON.stringify(event))
		.join("\n")

const runOf = (output: string): Run => ({
	...readTranscript(transcript(output)),
	changed: [],
	shimmed: [],
	sh: () => Promise.resolve({ ok: true, output: "" }),
})

describe("readTranscript", () => {
	it("pairs each call with its output", () => {
		const { calls, answer, seconds, failure } = readTranscript(transcript("found"))
		expect(calls).toEqual([{ tool: "Bash", input: "grep x", output: "found" }])
		expect({ answer, seconds, failure }).toEqual({ answer: "Done", seconds: 1.5, failure: null })
	})

	it("does not take a run that was cut short for one that finished", () => {
		expect(readTranscript("").failure).not.toBeNull()
		const limited = JSON.stringify({ type: "result", is_error: true, result: "Usage limit reached" })
		expect(readTranscript(limited).failure).toBe("Usage limit reached")
	})
})

it("fails a run whose search zsh refused", () => {
	expect(quotesGlobs.pass(runOf("(eval):1: no matches found: --include=*.ts"))).toBe(false)
	expect(quotesGlobs.pass(runOf("src/a.ts:1:x"))).toBe(true)
})

it("counts each case once in the total, however many runs it had", () => {
	const score = (name: string, passed: boolean): Score => ({
		case: name,
		split: "tune",
		run: 0,
		checks: { works: passed },
		turns: 1,
		outputTokens: 1,
		listPrice: 0,
		seconds: 1,
	})
	const scores = [score("a", true), score("b", false), score("b", false), score("b", false)]
	expect(table([{ label: "base", scores }])).toContain("| **tune** | all | 50% |")
})
