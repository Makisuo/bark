import { Result } from "effect"
import { describe, expect, it } from "vitest"
import { parseChord } from "./keys.ts"

/** The key press a chord parses to; a chord that fails to parse fails the test. */
const press = (chord: string, platform: NodeJS.Platform) => Result.getOrThrow(parseChord(chord, platform))

describe("parseChord", () => {
	it("types Enter as a carriage return", () => {
		const enter = press("Enter", "darwin")
		expect(enter.windowsVirtualKeyCode).toBe(13)
		expect(enter.text).toBe("\r")
		expect(enter.modifiers).toBe(0)
	})

	it("sends a Meta chord as a command, without text", () => {
		const selectAll = press("Meta+a", "darwin")
		expect(selectAll.modifiers).toBe(4)
		expect(selectAll.text).toBeUndefined()
		expect(selectAll.commands).toEqual(["selectAll"])
	})

	it("leaves editing commands to the page off macOS", () => {
		expect(press("Meta+a", "linux").commands).toEqual([])
	})

	it("shifts a letter to upper case", () => {
		const shifted = press("Shift+a", "darwin")
		expect(shifted.key).toBe("A")
		expect(shifted.text).toBe("A")
		expect(shifted.modifiers).toBe(8)
	})

	it("accepts aliases and modifier names in any case", () => {
		const escape = press("ctrl+esc", "darwin")
		expect(escape.key).toBe("Escape")
		expect(escape.modifiers).toBe(2)
	})

	it("reads a trailing plus as the plus key", () => {
		expect(press("Shift++", "darwin").key).toBe("+")
	})

	it("fails with what it does not know, without throwing", () => {
		expect(parseChord("Hyper+x", "darwin")).toEqual(Result.fail("Unknown modifier: Hyper"))
		expect(parseChord("Banana", "darwin")).toEqual(Result.fail("Unknown key: Banana"))
	})
})
