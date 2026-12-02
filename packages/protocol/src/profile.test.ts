import { describe, expect, it } from "vitest"
import { nextProfileName, nextProfileTheme, profileStep } from "./profile.ts"
import { DEFAULT_THEME_ID, PRESET_THEMES } from "./theme.ts"

describe("nextProfileTheme", () => {
	it("takes the first preset theme no profile has", () => {
		expect(nextProfileTheme([DEFAULT_THEME_ID])).toBe(PRESET_THEMES[1]?.id)
	})

	it("falls back to the default theme once every preset is taken", () => {
		expect(nextProfileTheme(PRESET_THEMES.map(({ id }) => id))).toBe(DEFAULT_THEME_ID)
	})
})

describe("nextProfileName", () => {
	it("numbers a new profile after the ones there are", () => {
		expect(nextProfileName(["Personal"])).toBe("Profile 2")
	})

	it("skips a number another profile already has", () => {
		expect(nextProfileName(["Personal", "Profile 2"])).toBe("Profile 3")
	})
})

describe("profileStep", () => {
	it("moves to the neighbour on either side", () => {
		expect(profileStep(1, 3, 1)).toBe(2)
		expect(profileStep(1, 3, -1)).toBe(0)
	})

	it("stops at the first and the last profile", () => {
		expect(profileStep(0, 3, -1)).toBeNull()
		expect(profileStep(2, 3, 1)).toBeNull()
	})
})
