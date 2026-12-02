import { DEFAULT_PROFILE_ID, DEFAULT_THEME_ID, ProfileId, ThemeId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { encodeSavedProfiles, profileDir, profilePartition, readProfiles } from "./profiles.ts"

const sky = ThemeId.make("sky")
const work = {
	id: ProfileId.make("w0rk"),
	name: "Work",
	themeId: sky,
	icon: { _tag: "Emoji", emoji: "💼" },
} as const
const personal = {
	id: DEFAULT_PROFILE_ID,
	name: "Personal",
	themeId: DEFAULT_THEME_ID,
	icon: { _tag: "Glyph", name: "home" },
} as const

describe("readProfiles", () => {
	it("starts with the default profile alone, in the theme the window had, when nothing is saved", () => {
		expect(readProfiles(undefined, DEFAULT_THEME_ID)).toEqual({
			profiles: [personal],
			active: DEFAULT_PROFILE_ID,
		})
		expect(readProfiles("not json", sky).profiles[0]?.themeId).toBe(sky)
	})

	it("reads back what it saved", () => {
		const saved = { profiles: [personal, work] as const, active: work.id }
		expect(readProfiles(encodeSavedProfiles(saved), DEFAULT_THEME_ID)).toEqual(saved)
	})

	it("falls back to the first profile when the active one is gone", () => {
		const saved = encodeSavedProfiles({ profiles: [work], active: DEFAULT_PROFILE_ID })
		expect(readProfiles(saved, DEFAULT_THEME_ID).active).toBe(work.id)
	})
})

describe("profile storage", () => {
	it("keeps the default profile where the browser kept everything before profiles", () => {
		expect(profileDir("/data", DEFAULT_PROFILE_ID)).toBe("/data")
		expect(profilePartition(DEFAULT_PROFILE_ID)).toBe("persist:bark")
	})

	it("gives every other profile a directory and a session of its own", () => {
		expect(profileDir("/data", work.id)).toBe("/data/profiles/w0rk")
		expect(profilePartition(work.id)).toBe("persist:bark-w0rk")
	})
})
