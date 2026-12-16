import { describe, expect, it } from "vitest"
import { NO_PRESSES, USE_BOTH_ANSWER_MS, pageKept, pageLeft, pressedToPage } from "./use-both.ts"

const start = 10_000

describe("Use Both", () => {
	it("offers the next press when the page kept the first", () => {
		const pressed = pressedToPage(NO_PRESSES, "⌘W", start)
		const answer = pageKept(pressed, "⌘W", start)
		expect(answer.kept).toBe(true)
		expect(answer.presses).toEqual(NO_PRESSES)
	})

	it("offers nothing when the page handed the press back", () => {
		const pressed = pressedToPage(NO_PRESSES, "⌘W", start)
		const left = pageLeft(pressed, "⌘W")
		expect(pageKept(left, "⌘W", start).kept).toBe(false)
	})

	it("judges only the latest press, so an earlier timer does not offer a later one", () => {
		const first = pressedToPage(NO_PRESSES, "⌘W", start)
		const second = pressedToPage(first, "⌘W", start + USE_BOTH_ANSWER_MS / 2)
		expect(pageKept(second, "⌘W", start).kept).toBe(false)
		expect(pageKept(second, "⌘W", start + USE_BOTH_ANSWER_MS / 2).kept).toBe(true)
	})

	it("keeps waiting for a press of other keys when another comes back", () => {
		const pressed = pressedToPage(NO_PRESSES, "⌘W", start)
		expect(pageLeft(pressed, "⌘F")).toEqual(pressed)
		expect(pageKept(pressed, "⌘F", start).kept).toBe(false)
	})
})
