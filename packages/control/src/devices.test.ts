import { describe, expect, it } from "vitest"
import { DEFAULT_DEVICES, presetOf } from "./devices.ts"

describe("presetOf", () => {
	it("knows the presets and the names agents reach for", () => {
		expect(presetOf("tablet")?.width).toBe(820)
		expect(presetOf("iPad")?.name).toBe("tablet")
		expect(presetOf(" iphone ")?.mobile).toBe(true)
		expect(presetOf("macbook")?.name).toBe("laptop")
	})

	it("knows no other name", () => {
		expect(presetOf("toaster")).toBeUndefined()
	})

	it("has a preset for every default device", () => {
		expect(DEFAULT_DEVICES.every((name) => presetOf(name) !== undefined)).toBe(true)
	})
})
