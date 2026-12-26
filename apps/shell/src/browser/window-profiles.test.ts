import { MAIN_WINDOW, WindowId } from "@bark/browser-state"
import { ProfileId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { makeWindowProfiles } from "./window-profiles.ts"

const other = WindowId.make("other")
const personal = { id: ProfileId.make("personal") }
const work = { id: ProfileId.make("work") }

describe("The profile each window shows", () => {
	it("switches one window's profile without changing the other's", () => {
		const windows = makeWindowProfiles()
		expect(windows.shownIn(MAIN_WINDOW)).toBeUndefined()
		windows.show(MAIN_WINDOW, personal)
		windows.show(other, personal)
		windows.show(other, work)
		expect(windows.shownIn(MAIN_WINDOW)).toBe(personal)
		expect(windows.shownIn(other)).toBe(work)
	})

	it("counts a profile as shown until no window shows it", () => {
		const windows = makeWindowProfiles()
		windows.show(MAIN_WINDOW, personal)
		windows.show(other, personal)
		windows.show(MAIN_WINDOW, work)
		expect(windows.isShown(personal.id)).toBe(true)
		windows.show(other, work)
		expect(windows.isShown(personal.id)).toBe(false)
	})
})
