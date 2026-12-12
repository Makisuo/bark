import { expect, it } from "vitest"
import { macWindowButtons } from "./window-buttons.ts"

it("restores the frame on reveal and refreshes the hover area after moving", () => {
	const origin = { x: 18, y: 18 }
	let frame = origin
	let hover = origin
	const place = macWindowButtons(
		{
			// Showing the buttons resets the frame. Only a height change updates AppKit's tracking area.
			setWindowButtonVisibility: (visible) => {
				if (visible) frame = { x: 9, y: 9 }
			},
			setWindowButtonPosition: (point) => {
				const next = point ?? origin
				if (next.y !== frame.y) hover = next
				frame = next
			},
		},
		origin,
	)

	place(true, 0, false)
	place(true, 540, false)
	expect(hover).toEqual({ x: 558, y: 18 })
	place(false, 0, false)
	place(true, 540, false)
	expect(frame).toEqual({ x: 558, y: 18 })

	// While moving, avoid repeatedly changing titlebar height. Settle even if x hasn't changed.
	place(true, 510, true)
	expect(frame).toEqual({ x: 528, y: 18 })
	expect(hover).toEqual({ x: 558, y: 18 })
	place(true, 510, false)
	expect(hover).toEqual(frame)

	// macOS can keep a sharing control beside the hidden traffic lights.
	for (const offset of [-260, 800]) {
		place(true, offset, true)
		place(false, 0, false)
		expect(frame).toEqual(origin)
	}
})
