import { describe, expect, it } from "vitest"
import {
	type Decision,
	decodeDecisions,
	encodeDecisions,
	originOf,
	permissionsAsked,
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

describe("permissionsAsked", () => {
	it.each([
		["geolocation", [], ["Location"]],
		["geolocation-approximate", [], ["Location"]],
		["notifications", [], ["Notifications"]],
		["media", ["video"], ["Camera"]],
		["media", ["audio"], ["Microphone"]],
		["media", ["audio", "video"], ["Camera", "Microphone"]],
		["media", ["unknown"], []],
		["clipboard-read", [], []],
	])("maps %s %j to %j", (permission, mediaTypes, asked) => {
		expect(permissionsAsked(permission, mediaTypes)).toEqual(asked)
	})
})

describe("verdictFor", () => {
	it("refuses a call that needs the blocked camera, even with the microphone allowed", () => {
		const decisions = withSetting(blocked, SITE, "Microphone", "Allow")
		expect(verdictFor(decisions, SITE, permissionsAsked("media", ["audio", "video"]))).toBe("Block")
		expect(verdictFor(decisions, SITE, permissionsAsked("media", ["audio"]))).toBe("Allow")
	})

	it("asks about what nobody decided, and grants what the site controls do not cover", () => {
		expect(verdictFor(blocked, SITE, ["Location"])).toBe("Ask")
		expect(verdictFor(blocked, SITE, permissionsAsked("fullscreen", []))).toBe("Allow")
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
