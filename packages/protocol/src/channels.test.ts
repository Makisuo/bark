import { describe, expect, it } from "vitest"
import { isTabActivity } from "./channels.ts"

describe("isTabActivity", () => {
	it("takes the shell's answer and nothing else", () => {
		expect(isTabActivity({ active: true, windowId: 3 })).toBe(true)
		expect(isTabActivity({ active: "yes", windowId: 3 })).toBe(false)
		expect(isTabActivity({ active: false })).toBe(false)
		expect(isTabActivity(null)).toBe(false)
		expect(isTabActivity(undefined)).toBe(false)
	})
})
