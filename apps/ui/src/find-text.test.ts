import { describe, expect, it } from "vitest"
import { findCount } from "./find-text.ts"

describe("findCount", () => {
	it("says which match is selected, of how many", () => {
		expect(findCount("bark", 12, 3)).toBe("3 of 12")
	})

	it("counts the matches before one is selected", () => {
		expect(findCount("bark", 12, 0)).toBe("12 matches")
		expect(findCount("bark", 1, 0)).toBe("1 match")
	})

	it("says when there are none, and nothing for an empty field", () => {
		expect(findCount("bark", 0, 0)).toBe("No matches")
		expect(findCount("", 0, 0)).toBe("")
	})
})
