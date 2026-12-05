import type { SitePermission } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import {
	appNameOf,
	Asked,
	askedFor,
	type Decision,
	decodeDecisions,
	encodeDecisions,
	originOf,
	permissionsFor,
	undecided,
	verdictFor,
	withAnswer,
	withoutOrigin,
	withSetting,
} from "./permissions.ts"

const SITE = "https://meet.example"
const blocked: ReadonlyArray<Decision> = [{ origin: SITE, permission: "Camera", setting: "Block" }]

describe("decodeDecisions", () => {
	it("reads back what was saved", () => {
		const saved = withSetting(blocked, SITE, "Location", "Allow")
		expect(decodeDecisions(encodeDecisions(saved))).toEqual(saved)
	})

	it.each([
		["a missing file", undefined],
		["text that is not JSON", "{"],
		[
			"a setting nobody can save",
			JSON.stringify([{ origin: SITE, permission: "Camera", setting: "Ask" }]),
		],
		["a permission the browser does not have", JSON.stringify([{ origin: SITE, permission: "Usb" }])],
	])("has no decisions for %s", (_name, text) => {
		expect(decodeDecisions(text)).toEqual([])
	})

	it("keeps the decisions it can read when one is from a newer Bark", () => {
		const text = JSON.stringify([...blocked, { origin: SITE, permission: "Usb", setting: "Allow" }])
		expect(decodeDecisions(text)).toEqual(blocked)
	})
})

describe("originOf", () => {
	it("keeps the scheme, host and port, and drops the path", () => {
		expect(originOf("http://localhost:5173/a/b?c#d")).toBe("http://localhost:5173")
	})

	it("is the extension for an extension's page", () => {
		expect(originOf("chrome-extension://abcdef/popup.html?x")).toBe("chrome-extension://abcdef")
	})

	it.each([["about:blank"], ["data:text/html,hi"], [""], ["not a url"]])("has none for %s", (url) => {
		expect(originOf(url)).toBeNull()
	})
})

describe("permissionsFor", () => {
	it("asks about everything a site was not decided for", () => {
		expect(permissionsFor(blocked, SITE)).toEqual({
			Camera: "Block",
			Microphone: "Ask",
			Location: "Ask",
			Notifications: "Ask",
			Apps: "Ask",
		})
	})

	it("keeps one site's decisions from another", () => {
		expect(permissionsFor(blocked, "https://other.example").Camera).toBe("Ask")
	})
})

describe("withSetting", () => {
	it("replaces the site's earlier decision rather than adding a second", () => {
		const allowed = withSetting(blocked, SITE, "Camera", "Allow")
		expect(allowed).toEqual([{ origin: SITE, permission: "Camera", setting: "Allow" }])
	})

	it("forgets the decision when it goes back to Ask", () => {
		expect(withSetting(blocked, SITE, "Camera", "Ask")).toEqual([])
	})

	it("leaves the site's other permissions and other sites alone", () => {
		const both = withSetting(blocked, "https://other.example", "Camera", "Allow")
		const next = withSetting(both, SITE, "Microphone", "Block")
		expect(permissionsFor(next, SITE)).toMatchObject({ Camera: "Block", Microphone: "Block" })
		expect(permissionsFor(next, "https://other.example").Camera).toBe("Allow")
	})
})

describe("withoutOrigin", () => {
	it("forgets everything decided for the site and nothing else", () => {
		const both = withSetting(blocked, "https://other.example", "Location", "Block")
		expect(withoutOrigin(both, SITE)).toEqual([
			{ origin: "https://other.example", permission: "Location", setting: "Block" },
		])
	})
})

describe("askedFor", () => {
	const site = (...permissions: ReadonlyArray<SitePermission>) => Asked.Site({ permissions })

	it.each([
		["geolocation", [], site("Location")],
		["geolocation-approximate", [], site("Location")],
		["notifications", [], site("Notifications")],
		["media", ["video"], site("Camera")],
		["media", ["audio"], site("Microphone")],
		["media", ["audio", "video"], site("Camera", "Microphone")],
		["media", ["unknown"], site()],
	])("maps %s %j to the site controls' %j", (permission, mediaTypes, asked) => {
		expect(askedFor(permission, { mediaTypes })).toEqual(asked)
	})

	it.each([
		"fullscreen",
		"pointerLock",
		"keyboardLock",
		"clipboard-sanitized-write",
		"mediaKeySystem",
		"display-capture",
		"hid",
		"fileSystem",
	])("grants %s, as Chrome does", (permission) => {
		expect(askedFor(permission)).toEqual(Asked.Granted())
	})

	it.each([
		"clipboard-read",
		"deprecated-sync-clipboard-read",
		"midi",
		"midiSysex",
		"idle-detection",
		"window-management",
		"storage-access",
		"top-level-storage-access",
		"speaker-selection",
		"unknown",
		"something-new",
	])("refuses %s, which nothing asks about", (permission) => {
		expect(askedFor(permission)).toEqual(Asked.Refused())
	})

	it("lets an extension's page read the clipboard when its manifest asks to", () => {
		expect(askedFor("clipboard-read", { extensionPermissions: ["clipboardRead"] })).toEqual(
			Asked.Granted(),
		)
		expect(askedFor("clipboard-read", { extensionPermissions: ["storage"] })).toEqual(Asked.Refused())
	})

	it("asks before a link opens in another app, and never opens the dangerous ones", () => {
		expect(askedFor("openExternal", { externalUrl: "zoommtg://zoom.us/join?confno=1" })).toEqual(
			site("Apps"),
		)
		expect(askedFor("openExternal", { externalUrl: "mailto:ada@example.com" })).toEqual(site("Apps"))
		for (const externalUrl of [
			"file:///Applications/Calculator.app",
			"javascript:alert(1)",
			"ms-msdt:/id PCWDiagnostic",
			"search-ms:query=x",
			"MS-OFFICECMD:x",
			"https://example.com/",
			"not a url",
			undefined,
		])
			expect(askedFor("openExternal", { externalUrl })).toEqual(Asked.Refused())
	})
})

describe("appNameOf", () => {
	it("names the app as people know it, or none", () => {
		expect(appNameOf("zoom.us.app")).toBe("zoom.us")
		expect(appNameOf("Visual Studio Code.app")).toBe("Visual Studio Code")
		expect(appNameOf("Code.exe")).toBe("Code")
		expect(appNameOf("")).toBeNull()
	})
})

describe("verdictFor", () => {
	it("refuses a call that needs the blocked camera, even with the microphone allowed", () => {
		const decisions = withSetting(blocked, SITE, "Microphone", "Allow")
		expect(verdictFor(decisions, SITE, ["Camera", "Microphone"])).toBe("Block")
		expect(verdictFor(decisions, SITE, ["Microphone"])).toBe("Allow")
	})

	it("asks about what nobody decided, opening an app's link too", () => {
		expect(verdictFor(blocked, SITE, ["Location"])).toBe("Ask")
		expect(verdictFor(blocked, SITE, ["Apps"])).toBe("Ask")
		expect(verdictFor(withSetting([], SITE, "Apps", "Block"), SITE, ["Apps"])).toBe("Block")
	})

	it("asks while one permission of a call is undecided", () => {
		const decisions = withSetting([], SITE, "Camera", "Allow")
		expect(verdictFor(decisions, SITE, ["Camera", "Microphone"])).toBe("Ask")
	})

	it("grants what the page was allowed once", () => {
		expect(verdictFor([], SITE, ["Location"], (permission) => permission === "Location")).toBe("Allow")
	})

	it("does not apply one site's block to another, or to a page without an origin", () => {
		expect(verdictFor(blocked, "https://other.example", ["Camera"])).toBe("Ask")
		expect(verdictFor(blocked, null, ["Camera"])).toBe("Ask")
	})
})

describe("undecided", () => {
	it("leaves out what was allowed, blocked or granted once", () => {
		const decisions = withSetting(blocked, SITE, "Microphone", "Allow")
		const asked = ["Camera", "Microphone", "Location", "Notifications"] as const
		expect(undecided(decisions, SITE, asked, (permission) => permission === "Location")).toEqual([
			"Notifications",
		])
	})
})

describe("withAnswer", () => {
	it("remembers the answer for every permission the prompt asked about", () => {
		const answered = withAnswer(blocked, "https://other.example", ["Camera", "Microphone"], "Allow")
		expect(permissionsFor(answered, "https://other.example")).toMatchObject({
			Camera: "Allow",
			Microphone: "Allow",
		})
		expect(permissionsFor(answered, SITE).Camera).toBe("Block")
	})
})
