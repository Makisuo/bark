import { describe, expect, it } from "vitest"
import { displayKeys, isMac, shortcutKeys, shortcutText } from "./keys.ts"

describe("isMac", () => {
	it("reads the traffic lights as macOS, and buttons Bark draws, shown or hidden, as not", () => {
		expect(isMac({ windowButtons: "System" })).toBe(true)
		expect(isMac({ windowButtons: "FullScreen" })).toBe(true)
		expect(isMac({ windowButtons: "Windows" })).toBe(false)
		expect(isMac({ windowButtons: "Hidden" })).toBe(false)
	})
})

describe("shortcutKeys", () => {
	it("keeps macOS symbols on macOS", () => {
		expect(shortcutKeys("⇧⌘T", true)).toEqual(["⇧", "⌘", "T"])
		expect(shortcutKeys("⌃⌘F", true)).toEqual(["⌃", "⌘", "F"])
	})

	it("maps modifiers and full screen off macOS", () => {
		expect(shortcutKeys("⇧⌘T", false)).toEqual(["Ctrl", "Shift", "T"])
		expect(shortcutKeys("⌥⇧⌘R", false)).toEqual(["Ctrl", "Alt", "Shift", "R"])
		expect(shortcutKeys("⇧⌘⌫", false)).toEqual(["Ctrl", "Shift", "Backspace"])
		expect(shortcutKeys("⌃⌘F", false)).toEqual(["F11"])
		expect(displayKeys(["⌘", "1–8"], false)).toEqual(["Ctrl", "1–8"])
	})
})

describe("shortcutText", () => {
	it("formats inline shortcuts for macOS and non-macOS", () => {
		expect(shortcutText("⌘S", true)).toBe("⌘S")
		expect(shortcutText("⌘S", false)).toBe("Ctrl+S")
		expect(shortcutText("⌘/", false)).toBe("Ctrl+/")
	})
})
