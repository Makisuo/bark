import { describe, expect, it } from "vitest"
import { wordsOf } from "./Toast.ts"

describe("the tip for a sidebar a drag hid", () => {
	it("names Toggle Sidebar's keys as they are bound, written for the platform", () => {
		expect(wordsOf({ id: 1, kind: "HidSidebar", keys: "⌘S" }, true).text).toBe(
			"⌘S shows and hides the Sidebar",
		)
		expect(wordsOf({ id: 1, kind: "HidSidebar", keys: "⌃⌥⌘S" }, true).text).toBe(
			"⌃⌥⌘S shows and hides the Sidebar",
		)
		expect(wordsOf({ id: 1, kind: "HidSidebar", keys: "⌘S" }, false).text).toBe(
			"Ctrl+S shows and hides the Sidebar",
		)
	})

	it("points to the View menu when Toggle Sidebar has no keys", () => {
		expect(wordsOf({ id: 1, kind: "HidSidebar" }, true).text).toBe("The View menu shows the Sidebar")
	})
})
