import { describe, expect, it } from "vitest"
import { steppedSection, updateText } from "./Settings.ts"

describe("steppedSection", () => {
	it("moves down and up the sections, round at either end", () => {
		expect(steppedSection("General", 1)).toBe("Appearance")
		expect(steppedSection("General", -1)).toBe("About")
		expect(steppedSection("About", 1)).toBe("General")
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
