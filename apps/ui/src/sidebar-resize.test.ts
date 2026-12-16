import { describe, expect, it } from "vitest"
import { type ResizeOutcome, startResize, stepResize } from "./sidebar-resize.ts"

/**
 * A drag of the sidebar's edge through `widths`, one reading every `interval` ms, against Arc's as Cra read
 * it step by step from an offline Arc (issue #287). Each step moves 1–14 points, so 100 ms apart is slow.
 */
const trace = (from: number, widths: ReadonlyArray<number>, interval = 1000) => {
	let resize = startResize(from, 0)
	return widths.map((width, i): ResizeOutcome => {
		const step = stepResize(resize, width - from, (i + 1) * interval)
		resize = step.resize
		return step.outcome
	})
}
const sized = (widths: ReadonlyArray<number>) => widths.map((width) => ({ _tag: "Width", width }))
const hidden = { _tag: "Hidden" }

describe("a drag of the sidebar's edge, as Arc's", () => {
	it("snaps to 228 on the way down within 14 above, and lets go past 20 below", () => {
		expect(trace(260, [258, 244, 242, 240, 230, 228, 220, 216, 214, 208, 207, 200])).toEqual(
			sized([258, 244, 242, 228, 228, 228, 228, 228, 228, 228, 207, 200]),
		)
	})

	it("snaps only once it reaches 228 on the way up, and lets go past 20 above", () => {
		expect(trace(200, [201, 214, 215, 227, 228, 229, 241, 242, 248, 249, 250])).toEqual(
			sized([201, 214, 215, 227, 228, 228, 228, 228, 228, 249, 250]),
		)
	})

	it("holds a drag that wobbles about where the snap takes hold, with one tick", () => {
		// Snapped, the pointer goes 15 past and back again, and again: Arc's 14 either way would let go
		// and take hold each time, jumping 13 points and ticking.
		let resize = startResize(260, 0)
		let ticks = 0
		for (const [i, width] of [240, 213, 241, 213, 241, 213].entries()) {
			const step = stepResize(resize, width - 260, (i + 1) * 1000)
			if (step.resize.snapped && !resize.snapped) ticks += 1
			resize = step.resize
			expect(step.outcome).toEqual({ _tag: "Width", width: 228 })
		}
		expect(ticks).toBe(1)
	})

	it("lets a quick drag go by without snapping", () => {
		// 20 points in 100 ms: 200 a second.
		expect(trace(260, [240, 220], 100)).toEqual(sized([240, 220]))
	})

	it("holds 164, hides under 82, and comes back at 164", () => {
		expect(trace(200, [170, 150, 84, 82, 81, 60, 61, 81, 85, 149])).toEqual([
			...sized([170, 164, 164, 164]),
			hidden,
			hidden,
			hidden,
			hidden,
			...sized([164, 164]),
		])
	})

	it("measures speed over a frame at least, so readings a frame takes together do not look fast", () => {
		// A tenth of a point at a time, two of them microseconds apart: a slow drag that comes within 14 of
		// 228 at the last.
		let resize = startResize(241, 0)
		const outcomes: Array<ResizeOutcome> = []
		for (const [translation, at] of [
			[-0.1, 1000],
			[-0.2, 1000.005],
			[-0.3, 1000.01],
		] as const) {
			const step = stepResize(resize, translation, at)
			resize = step.resize
			outcomes.push(step.outcome)
		}
		expect(outcomes.at(-1)).toEqual({ _tag: "Width", width: 228 })
	})

	it("reads a quick drag from a fast pointer as quick, though each reading moves the edge only a little", () => {
		// A 500 Hz pointer: 0.3 of a point every 2 ms is 150 a second, from 240 down past 228 to 220.
		let resize = startResize(240, 0)
		const held: Array<number> = []
		for (let i = 1; i <= 66; i++) {
			const step = stepResize(resize, -0.3 * i, 2 * i)
			resize = step.resize
			if (resize.snapped) held.push(i)
		}
		expect(held).toEqual([])
	})

	it("reads a flick that comes on the heels of a slow reading as quick", () => {
		// 20 a second down to 243, then 15 points in 4 ms, to 228.
		const slow = stepResize(startResize(260, 0), -17, 850)
		const flick = stepResize(slow.resize, -32, 854)
		expect(flick.resize.snapped).toBe(false)
	})

	it("takes a reading that did not move the edge as no step, so a quick drag does not snap on it", () => {
		const quick = stepResize(startResize(300, 0), -60, 100)
		expect(quick.outcome).toEqual({ _tag: "Width", width: 240 })
		const still = stepResize(quick.resize, -60, 101)
		expect(still.outcome).toEqual({ _tag: "Width", width: 240 })
		expect(still.resize).toBe(quick.resize)
	})

	it("does not tick for a drag that begins at 228 and stays near it", () => {
		const start = startResize(228, 0)
		expect(start.snapped).toBe(true)
		expect(stepResize(start, 1, 1000).resize.snapped).toBe(true)
	})

	it("keeps the edge under the pointer, within 164 and 500", () => {
		expect(trace(300, [100, 290, 520])).toEqual(sized([164, 290, 500]))
	})

	it("remembers the width it started from, which hiding keeps", () => {
		const { resize } = stepResize(startResize(310, 0), -250, 10)
		expect(resize).toMatchObject({ start: 310, hidden: true })
	})
})
