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
	it("snaps to 228 on the way down, from 14 above to 14 below", () => {
		expect(trace(260, [258, 244, 242, 240, 230, 228, 220, 216, 214, 200])).toEqual(
			sized([258, 244, 242, 228, 228, 228, 228, 228, 214, 200]),
		)
	})

	it("snaps only once it reaches 228 on the way up", () => {
		expect(trace(200, [201, 214, 215, 227, 228, 229, 241, 242, 250])).toEqual(
			sized([201, 214, 215, 227, 228, 228, 228, 242, 250]),
		)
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

	it("keeps the edge under the pointer, within 164 and 500", () => {
		expect(trace(300, [100, 290, 520])).toEqual(sized([164, 290, 500]))
	})

	it("remembers the width it started from, which hiding keeps", () => {
		const { resize } = stepResize(startResize(310, 0), -250, 10)
		expect(resize).toMatchObject({ start: 310, hidden: true })
	})
})
