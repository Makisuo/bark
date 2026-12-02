import { describe, expect, it } from "vitest"
import { parseChord } from "./keys.ts"

describe("parseChord", () => {
	it("types Enter as a carriage return", () => {
		const enter = parseChord("Enter", "darwin")
		expect(enter.windowsVirtualKeyCode).toBe(13)
		expect(enter.text).toBe("\r")
		expect(enter.modifiers).toBe(0)
	})

	it("sends a Meta chord as a command, without text", () => {
		const selectAll = parseChord("Meta+a", "darwin")
		expect(selectAll.modifiers).toBe(4)
		expect(selectAll.text).toBeUndefined()
		expect(selectAll.commands).toEqual(["selectAll"])
	})

	it("leaves editing commands to the page off macOS", () => {
		expect(parseChord("Meta+a", "linux").commands).toEqual([])
	})

	it("shifts a letter to upper case", () => {
		const shifted = parseChord("Shift+a", "darwin")
		expect(shifted.key).toBe("A")
		expect(shifted.text).toBe("A")
		expect(shifted.modifiers).toBe(8)
	})

	it("accepts aliases and modifier names in any case", () => {
		const escape = parseChord("ctrl+esc", "darwin")
		expect(escape.key).toBe("Escape")
		expect(escape.modifiers).toBe(2)
	})

	it("reads a trailing plus as the plus key", () => {
		expect(parseChord("Shift++", "darwin").key).toBe("+")
	})

	it("refuses a key it does not know", () => {
		expect(() => parseChord("Hyper+x", "darwin")).toThrow("Unknown modifier")
		expect(() => parseChord("Banana", "darwin")).toThrow("Unknown key")
	})
})
