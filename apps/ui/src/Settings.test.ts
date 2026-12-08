import { describe, expect, it } from "vitest"
import { DEFAULT_BROWSING_DATA } from "@bark/protocol"
import {
	appIconPicture,
	appIconTitle,
	clearSummary,
	steppedSection,
	updateText,
	windowButtonsDetail,
} from "./Settings.ts"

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

describe("app icons", () => {
	it("shows Bark's own in the system's appearance and each alternate as it is", () => {
		expect(appIconPicture("Default", "Light")).toBe("./app-icons/Default.webp")
		expect(appIconPicture("Default", "Dark")).toBe("./app-icons/Default-Dark.webp")
		expect(appIconPicture("GoldOnyx", "Dark")).toBe("./app-icons/GoldOnyx.webp")
	})

	it("calls Bark's own plain Bark and the others by their name after it", () => {
		expect(appIconTitle("Default")).toBe("Bark")
		expect(appIconTitle("RoseGold")).toBe("Bark Rose Gold")
	})
})

describe("windowButtonsDetail", () => {
	it("says where the buttons are while they show, and what stands in for them once hidden", () => {
		expect(windowButtonsDetail({ windowButtons: "Windows", addressBar: "Sidebar" })).toContain(
			"Minimize, maximize and close",
		)
		expect(windowButtonsDetail({ windowButtons: "Hidden", addressBar: "Sidebar" })).toBe(
			"Hidden: your window manager's keys move, resize and close the window.",
		)
		expect(windowButtonsDetail({ windowButtons: "Hidden", addressBar: "TopBar" })).toContain(
			"with the sidebar's top row",
		)
	})

	it("places them in the unified top bar, and says they left it", () => {
		expect(windowButtonsDetail({ windowButtons: "Windows", addressBar: "Unified" })).toContain(
			"at the right of the top bar",
		)
		expect(windowButtonsDetail({ windowButtons: "Hidden", addressBar: "Unified" })).toContain(
			"Hidden from the top bar",
		)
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
