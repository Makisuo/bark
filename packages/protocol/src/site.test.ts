import { describe, expect, it } from "vitest"
import {
	promptWish,
	securityOf,
	nextPermissionSetting,
	type PermissionSetting,
	settingsPageOf,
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

describe("securityOf", () => {
	it.each([
		["https://example.com/", false, "Secure"],
		["https://example.com/", true, "CertificateError"],
		["http://example.com/", false, "NotSecure"],
		["http://example.com/", true, "NotSecure"],
		["http://localhost:5173/https://", false, "NotSecure"],
		["about:blank", false, "NotSecure"],
		["chrome-extension://abc/popup.html", false, "NotSecure"],
	] as const)("says %s with a certificate error %s is %s", (url, certificateError, security) => {
		expect(securityOf({ url, certificateError })).toBe(security)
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

describe("settingsPageOf", () => {
	it("opens Settings ▸ Extensions for Bark's and Chrome's extensions page", () => {
		expect(settingsPageOf("bark://store/")).toEqual({ section: "Extensions" })
		expect(settingsPageOf("chrome://store")).toBeNull()
		expect(settingsPageOf("bark://extensions")).toEqual({ section: "Extensions" })
		expect(settingsPageOf("chrome://extensions/")).toEqual({ section: "Extensions" })
		expect(settingsPageOf("CHROME://Extensions?id=abc")).toEqual({ section: "Extensions" })
	})

	it("opens the section a settings page names, or Settings where it was", () => {
		expect(settingsPageOf("bark://settings")).toEqual({ section: null })
		expect(settingsPageOf("bark://settings/agents")).toEqual({ section: "Agents" })
		expect(settingsPageOf("chrome://settings/clearBrowserData")).toEqual({ section: "Privacy" })
		expect(settingsPageOf("chrome://settings/nothing-here")).toEqual({ section: null })
	})

	it("leaves every other address to load as it is", () => {
		expect(settingsPageOf("chrome://gpu")).toBeNull()
		expect(settingsPageOf("https://example.com/extensions")).toBeNull()
		expect(settingsPageOf("chrome-extension://abc/popup.html")).toBeNull()
	})
})
