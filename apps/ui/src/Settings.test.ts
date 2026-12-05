import { describe, expect, it } from "vitest"
import { DEFAULT_BROWSING_DATA } from "@bark/protocol"
import { clearSummary, steppedSection, updateText } from "./Settings.ts"

describe("steppedSection", () => {
	it("moves down and up the sections, round at either end", () => {
		expect(steppedSection("General", 1)).toBe("Appearance")
		expect(steppedSection("General", -1)).toBe("About")
		expect(steppedSection("About", 1)).toBe("General")
		expect(steppedSection("Extensions", 1)).toBe("Privacy")
	})
})

describe("clearSummary", () => {
	it("names what will be cleared, and from when", () => {
		expect(clearSummary(DEFAULT_BROWSING_DATA)).toBe(
			"Clear browsing history, cookies and site data and cached images and files from the last hour?",
		)
		expect(clearSummary({ ...DEFAULT_BROWSING_DATA, range: "Today", cookies: false, cache: false })).toBe(
			"Clear browsing history from today?",
		)
		expect(
			clearSummary({
				range: "AllTime",
				history: false,
				cookies: false,
				cache: true,
				downloads: true,
			}),
		).toBe("Clear cached images and files and downloads list from all time?")
	})
})

describe("updateText", () => {
	it("says what the update is doing", () => {
		const update = (status: Parameters<typeof updateText>[0]["status"]) => ({
			version: "0.1.2",
			manual: true,
			status,
		})
		expect(updateText(update({ _tag: "Ready", version: "0.2.0" }))).toBe(
			"Bark 0.2.0 is ready, and installs when Bark restarts.",
		)
		expect(updateText(update({ _tag: "Failed", message: "No network." }))).toBe("No network.")
	})
})
