import { describe, expect, it } from "vitest"
import { quarantineValue, zoneIdentifier } from "./quarantine.ts"

describe("quarantineValue", () => {
	it("writes the flags, the time in hex seconds, Bark and the event's id", () => {
		expect(quarantineValue(1_700_000_000_500, "A1B2")).toBe("0081;6553f100;Bark;A1B2")
	})
})

describe("zoneIdentifier", () => {
	it("puts the file in the internet zone with where it came from", () => {
		expect(
			zoneIdentifier({ url: "https://cdn.example.com/setup.exe", referrer: "https://example.com/get" }),
		).toBe(
			"[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://example.com/get\r\nHostUrl=https://cdn.example.com/setup.exe\r\n",
		)
	})

	it("leaves out a user name and password", () => {
		expect(zoneIdentifier({ url: "https://ada:secret@example.com/a.msi", referrer: undefined })).toBe(
			"[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/a.msi\r\n",
		)
	})

	it("says about:internet for an address that is not the web's", () => {
		expect(zoneIdentifier({ url: "blob:https://example.com/1234", referrer: "about:blank" })).toBe(
			"[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=about:internet\r\n",
		)
	})
})
