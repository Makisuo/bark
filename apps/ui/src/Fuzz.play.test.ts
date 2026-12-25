/**
 * The model fuzzer (`fuzz/`): random sequences of what a person, a page and the host do, run against the
 * real browser over the memory engines, every invariant checked after every step, and a failure shrunk to
 * its fewest steps. CI runs fixed seeds, which every change must pass, and one new seed it logs, which
 * looks somewhere new each time.
 *
 * - `BARK_FUZZ_SEED=N` runs that seed alone; `BARK_FUZZ_RUNS` and `BARK_FUZZ_STEPS` set how many
 *   sequences and how long (`bun run fuzz:long` runs many more).
 * - `BARK_FUZZ_REPLAY='…'` runs the failure a report printed, with its shrinking, and nothing else. It needs
 *   the `BARK_FUZZ_STEPS` the report was made with, which the report prints.
 * - `BARK_FUZZ_TRACE=1` prints the browser after each step.
 */
import { Effect } from "effect"
import { expect, it } from "vitest"
import { fuzz } from "./fuzz/run.ts"

const numberIn = (name: string, fallback: number) => {
	const value = Number(process.env[name])
	return Number.isFinite(value) && process.env[name] !== "" && process.env[name] !== undefined
		? value
		: fallback
}

/** Seeds every run checks: a failure in one is a regression. */
// 328542800: the tab switcher named a card for a tab closed while it was open and, at night's length, a
// Favorite titled with a space had no name.
const FIXED = [1, 2, 3, 328542800]
const runs = numberIn("BARK_FUZZ_RUNS", 60)
const steps = numberIn("BARK_FUZZ_STEPS", 30)
const replay = process.env.BARK_FUZZ_REPLAY || undefined
const given = process.env.BARK_FUZZ_SEED ? numberIn("BARK_FUZZ_SEED", 0) : undefined
const fresh = Math.floor(Math.random() * 2 ** 31)
const seeds = replay ? [0] : given !== undefined ? [given] : [...FIXED, fresh]
if (given === undefined && !replay)
	process.stderr.write(
		`Model fuzz: seeds ${seeds.join(", ")} (BARK_FUZZ_SEED=${fresh} runs the new one again)\n`,
	)

/** Room for shrinking a long failure, which runs its sequence many times. */
const timeout = 60_000 + runs * steps * 40

for (const seed of seeds)
	it(
		replay ? "replays a model fuzz failure" : `keeps every invariant for model fuzz seed ${seed}`,
		// One seed at a time: in turns on one thread, each sequence's time limit would count the others' steps.
		{ timeout, concurrent: false },
		() =>
			Effect.runPromise(fuzz({ seed, runs, steps, replay })).then((report) =>
				expect(report).toBeUndefined(),
			),
	)
