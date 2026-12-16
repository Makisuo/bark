/** Ported from Cra's `CommandBarSelectionKeysTests`. */
import { describe, expect, it } from "vitest"
import { selectionStep } from "./palette-keys.ts"

const none = { ctrl: false, alt: false, meta: false, shift: false }
const ctrl = { ...none, ctrl: true }

describe("selectionStep", () => {
	// Cra #1102: ⌃J ⌃J ⌃K went to the second row, the third, then the second again.
	it.each([
		["ArrowDown", none, 1],
		["ArrowUp", none, -1],
		["j", ctrl, 1],
		["n", ctrl, 1],
		["k", ctrl, -1],
		["p", ctrl, -1],
		["J", ctrl, 1],
		["j", none, undefined],
		["a", ctrl, undefined],
		["ArrowDown", { ...none, shift: true }, undefined],
		["j", { ...ctrl, meta: true }, undefined],
	])("on macOS %s with %o moves %s", (key, modifiers, by) => {
		expect(selectionStep(key, modifiers, true)).toBe(by)
	})

	// Fable's review of #91: Ctrl+N and Ctrl+P are the app's own shortcuts on Windows and Linux.
	it.each([
		["ArrowDown", none, 1],
		["ArrowUp", none, -1],
		["j", ctrl, undefined],
		["n", ctrl, undefined],
		["k", ctrl, undefined],
		["p", ctrl, undefined],
	])("elsewhere %s with %o moves %s", (key, modifiers, by) => {
		expect(selectionStep(key, modifiers, false)).toBe(by)
	})
})
