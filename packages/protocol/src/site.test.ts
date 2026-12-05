import { describe, expect, it } from "vitest"
import {
	isSecure,
	promptWish,
	nextPermissionSetting,
	type PermissionSetting,
	ZOOM_MAX,
	ZOOM_MIN,
	zoomed,
} from "./site.ts"

describe("nextPermissionSetting", () => {
	it("comes back to where it started after every setting was shown once", () => {
		const seen: Array<PermissionSetting> = []
		let setting: PermissionSetting = "Ask"
		for (let i = 0; i < 3; i++) {
			seen.push(setting)
			setting = nextPermissionSetting(setting)
		}
		expect(seen).toEqual(["Ask", "Allow", "Block"])
		expect(setting).toBe("Ask")
	})
})

describe("zoomed", () => {
	it("steps by ten percent either way", () => {
		expect(zoomed(100, "In")).toBe(110)
		expect(zoomed(100, "Out")).toBe(90)
	})

	it("stops at the smallest and the largest zoom", () => {
		expect(zoomed(ZOOM_MAX, "In")).toBe(ZOOM_MAX)
		expect(zoomed(ZOOM_MIN, "Out")).toBe(ZOOM_MIN)
		expect(zoomed(ZOOM_MAX - 5, "In")).toBe(ZOOM_MAX)
	})

	it("resets to actual size from anywhere", () => {
		expect(zoomed(250, "Reset")).toBe(100)
	})
})

describe("isSecure", () => {
	it.each([
		["https://example.com/", true],
		["http://example.com/", false],
		["http://localhost:5173/https://", false],
		["about:blank", false],
		["chrome-extension://abc/popup.html", false],
	])("says whether %s is secure: %s", (url, secure) => {
		expect(isSecure(url)).toBe(secure)
	})
})

describe("promptWish", () => {
	it.each([
		[["Location"], "know your location"],
		[["Camera", "Microphone"], "use your camera and microphone"],
		[["Microphone", "Camera", "Notifications"], "use your camera and microphone and show notifications"],
		[
			["Location", "Notifications", "Camera"],
			"know your location, show notifications and use your camera",
		],
	] as const)("says %j as “%s”", (permissions, wish) => {
		expect(promptWish(permissions)).toBe(wish)
	})

	it("names the app a link opens in, else the kind of link", () => {
		expect(promptWish(["Apps"], { scheme: "zoommtg", app: "zoom.us" })).toBe("open zoom.us")
		expect(promptWish(["Apps"], { scheme: "vscode", app: null })).toBe(
			"open a vscode: link in another app",
		)
		expect(promptWish(["Apps"])).toBe("open a link in another app")
	})
})
