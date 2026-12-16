import { describe, expect, it } from "vitest"
import { steppedIndex, WHEEL_IDLE, wheelStep, type WheelSpaces } from "./space-switch.ts"

/** Feeds `events` of `[lines, at]` in order, and gives the steps they make. */
const run = (events: ReadonlyArray<readonly [number, number]>, from: WheelSpaces = WHEEL_IDLE) => {
	let state = from
	return events.map(([lines, at]) => {
		const next = wheelStep(state, lines, at)
		state = next.state
		return next.step
	})
}

describe("wheel space switch", () => {
	it("does nothing for one line, and switches once past one line of quick notches", () => {
		expect(run([[1, 0]])).toEqual([0])
		expect(run([[2, 0]])).toEqual([1])
		expect(run([[-2, 0]])).toEqual([-1])
		// Two notches 35 ms apart add up; 65 ms apart they never do (Arc's 0.05 s pause).
		expect(
			run([
				[1, 0],
				[1, 35],
			]),
		).toEqual([0, 1])
		expect(
			run([
				[1, 0],
				[1, 65],
				[1, 130],
			]),
		).toEqual([0, 0, 0])
	})

	it("waits out a 0.25 s cooldown after a switch, counting nothing in it", () => {
		const burst = Array.from({ length: 12 }, (_, i) => [1, i * 20] as const)
		// A 0.22 s flick switches once; the events in the cooldown add nothing up for after it.
		expect(run(burst).filter((step) => step !== 0)).toEqual([1])
		expect(
			run([
				[2, 0],
				[2, 250],
				[2, 251],
			]),
		).toEqual([1, 0, 1])
	})

	it("stops at the first and last profile", () => {
		expect(steppedIndex(0, 3, -1)).toBeNull()
		expect(steppedIndex(2, 3, 1)).toBeNull()
		expect(steppedIndex(1, 3, 1)).toBe(2)
		expect(steppedIndex(1, 3, 0)).toBeNull()
	})
})
