import { describe, expect, it } from "vitest"
import {
	IDLE,
	quiet,
	shownOffset,
	type SwipeContext,
	type SwipeOutcome,
	type SwipeState,
	SWIPE_QUIET_MS,
	type WheelSample,
	wheel,
} from "./swipe.ts"

const first: SwipeContext = { index: 0, count: 3, width: 260 }

/**
 * The fingers moving: uneven deltas, as a trackpad reports them, every `interval` ms. A positive `dx`
 * swipes towards the next profile.
 */
const fingers = (deltas: ReadonlyArray<number>, interval = 12, start = 0): Array<WheelSample> =>
	deltas.map((dx, i) => ({ dx, dy: 0, at: start + i * interval }))

/** macOS's momentum after the fingers lift: a smooth tail shrinking by `decay` every 16ms. */
const momentum = (from: number, decay: number, start: number): Array<WheelSample> => {
	const tail: Array<WheelSample> = []
	for (let dx = from * decay, at = start + 16; Math.abs(dx) >= 0.5; dx *= decay, at += 16)
		tail.push({ dx: Math.round(dx * 10) / 10, dy: 0, at })
	return tail
}

/** Plays a stream through the swipe, going quiet wherever the stream pauses, and at its end. */
const play = (samples: ReadonlyArray<WheelSample>, context: SwipeContext) => {
	let state: SwipeState = IDLE
	const outcomes: Array<SwipeOutcome> = []
	let lastAt = -Infinity
	for (const sample of samples) {
		if (sample.at - lastAt >= SWIPE_QUIET_MS && state._tag !== "Idle") {
			const step = quiet(state, context)
			state = step.state
			outcomes.push(step.outcome)
		}
		const step = wheel(state, sample, context)
		state = step.state
		outcomes.push(step.outcome)
		lastAt = sample.at
	}
	const end = quiet(state, context)
	outcomes.push(end.outcome)
	const landedAt = outcomes.findIndex((outcome) => outcome._tag === "Land")
	const landed = outcomes[landedAt]
	return {
		outcomes,
		landedAt,
		landedOn: landed?._tag === "Land" ? landed.index : null,
		final: end.state,
	}
}

const uneven = (count: number, around: number) =>
	Array.from({ length: count }, (_, i) => around + [0.5, -1, 1.5, -0.5][i % 4]!)

describe("the profile swipe", () => {
	it("goes to the next profile after a slow drag past half the sidebar", () => {
		const stream = fingers(uneven(40, 4.5))
		expect(play(stream, first).landedOn).toBe(1)
	})

	it("springs back from a slow drag that stops short of half", () => {
		const stream = fingers(uneven(14, 4.5))
		expect(play(stream, first).landedOn).toBe(0)
	})

	it("goes over on a short flick, as soon as the fingers lift", () => {
		const flick = fingers([8, 14, 20, 22], 8)
		const tail = momentum(22, 0.92, 24)
		const run = play([...flick, ...tail], first)
		expect(run.landedOn).toBe(1)
		// It lands a few events into the tail, not after the tail has run out.
		expect(run.landedAt).toBeLessThan(flick.length + 8)
		expect(tail.length).toBeGreaterThan(20)
	})

	it("swallows the rest of the momentum once it has landed", () => {
		const run = play([...fingers([8, 14, 20, 22], 8), ...momentum(22, 0.92, 24)], first)
		const after = run.outcomes.slice(run.landedAt + 1, -1)
		expect(after.every((outcome) => outcome._tag === "Swallow")).toBe(true)
		expect(run.final).toEqual(IDLE)
	})

	it("springs back from a nudge, momentum and all", () => {
		const run = play([...fingers([2, 3, 3], 10), ...momentum(3, 0.8, 20)], first)
		expect(run.landedOn).toBe(0)
	})

	it("goes back to the previous profile the other way", () => {
		const stream = fingers(uneven(40, -4.5))
		expect(play(stream, { ...first, index: 1 }).landedOn).toBe(0)
	})

	it("stays on the last profile, with a rubber band past it", () => {
		const last = { ...first, index: 2 }
		expect(play(fingers(uneven(40, 4.5)), last).landedOn).toBe(2)
		expect(Math.abs(shownOffset(-200, last))).toBeLessThan(last.width * 0.18)
		expect(shownOffset(-100, first)).toBe(-100)
	})

	it("lands as soon as a whole pane has been dragged over", () => {
		const run = play(fingers(Array.from({ length: 30 }, () => 12)), first)
		expect(run.landedOn).toBe(1)
		expect(run.landedAt).toBeLessThan(23)
	})

	it("leaves a vertical scroll to the tabs", () => {
		const scroll = fingers([2, 1, 3]).map((sample) => ({ ...sample, dy: 30 }))
		expect(
			play(scroll, first)
				.outcomes.slice(0, -1)
				.every((each) => each._tag === "Ignore"),
		).toBe(true)
	})

	it("starts the next swipe once the last one's tail has gone quiet", () => {
		const one = [...fingers([8, 14, 20, 22], 8), ...momentum(22, 0.92, 24)]
		const later = (one.at(-1)?.at ?? 0) + 200
		const run = play([...one, ...fingers([8, 14, 20, 22], 8, later), ...momentum(22, 0.92, later + 24)], {
			...first,
			index: 1,
		})
		expect(run.outcomes.filter((outcome) => outcome._tag === "Land")).toHaveLength(2)
	})

	it("is not swiping with a single profile", () => {
		expect(play(fingers(uneven(40, 4.5)), { ...first, count: 1 }).landedOn).toBeNull()
	})
})
