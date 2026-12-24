/**
 * Runs the model fuzzer: generates sequences of steps from a seed, runs each in a fresh browser
 * (`runModel`), and shrinks the first one that breaks an invariant to as few, simple steps as still break
 * it. A failure prints the seed and Effect's replay token, which run exactly that sequence again.
 */
import { Arbitrary, Effect } from "effect"
import { describe, type Run, runs as generate } from "./actions.ts"
import { runModel } from "./model.ts"

export interface FuzzOptions {
	readonly seed: number
	/** Sequences to try. */
	readonly runs: number
	/** The most steps in a sequence. */
	readonly steps: number
	/** A replay token from an earlier failure, which runs that failure's sequence and shrinks alone. */
	readonly replay?: string | undefined
	readonly maxShrinks?: number | undefined
}

/** Why the run failed: an invariant's message, or whatever the browser threw. */
const reasonOf = (error: unknown) =>
	error instanceof Error ? error.message : typeof error === "object" ? JSON.stringify(error) : String(error)

/** Runs one sequence: true when every invariant held, a failure with the reason otherwise. */
const property = (run: Run) =>
	Effect.tryPromise({ try: () => runModel(run), catch: reasonOf }).pipe(Effect.as(true))

/** Undefined when every sequence passed; otherwise the repro to print. */
export const fuzz = ({ seed, runs, steps, replay, maxShrinks = 400 }: FuzzOptions) =>
	Arbitrary.checkEffect(generate(steps), property, {
		seed,
		runs,
		size: steps,
		maxShrinks,
		replay,
	}).pipe(
		Effect.map((result) =>
			result._tag === "Passed"
				? undefined
				: result._tag === "Falsified"
					? [
							`Model fuzz failed (seed ${seed}, ${result.runs} runs, ${result.shrinks} shrinks).`,
							result.failure._tag === "PropertyError" ? result.failure.error : "Returned false",
							"",
							"Shrunk to " +
								result.shrunkInput.steps.length +
								" steps, renders flushed " +
								JSON.stringify(result.shrunkInput.flush) +
								":",
							...result.shrunkInput.steps.map((step, at) => `  ${at}. ${describe(step)}`),
							"",
							// The token counts from sequences of at most `steps` steps: with another limit it is another one.
							`Replay: BARK_FUZZ_STEPS=${steps} BARK_FUZZ_REPLAY='${result.replay}' bun run fuzz`,
							`Or the whole run: BARK_FUZZ_SEED=${seed} BARK_FUZZ_RUNS=${runs} BARK_FUZZ_STEPS=${steps} bun run fuzz`,
						].join("\n")
					: result._tag === "ReplayMismatch" && result.reason === "PropertyPassed"
						? (process.stderr.write("Model fuzz: the replayed failure passes now.\n"), undefined)
						: `Model fuzz did not run (seed ${seed}): ${JSON.stringify(result)}`,
		),
	)
