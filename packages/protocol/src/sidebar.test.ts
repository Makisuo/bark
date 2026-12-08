import { describe, expect, it } from "vitest"
import {
	CONTENT_INSET,
	nextAddressBar,
	normalizeAddressBar,
	pageTopOf,
	TOP_BAR_HEIGHT,
	UNIFIED_BAR_HEIGHT,
} from "./sidebar.ts"

describe("address bar layouts", () => {
	it("places the page under the bar for TopBar and Unified, and at the inset for Sidebar", () => {
		expect(pageTopOf("Sidebar")).toBe(CONTENT_INSET)
		expect(pageTopOf("TopBar")).toBe(CONTENT_INSET + TOP_BAR_HEIGHT)
		expect(pageTopOf("Unified")).toBe(UNIFIED_BAR_HEIGHT)
	})

	it("keeps Unified off macOS and allows it on Windows and Linux", () => {
		expect(normalizeAddressBar("Unified", false)).toBe("Sidebar")
		expect(normalizeAddressBar("TopBar", false)).toBe("TopBar")
		expect(normalizeAddressBar("Unified", true)).toBe("Unified")
	})

	it("cycles between Sidebar and TopBar on macOS, and includes Unified elsewhere", () => {
		expect(nextAddressBar("Sidebar", false)).toBe("TopBar")
		expect(nextAddressBar("TopBar", false)).toBe("Sidebar")
		expect(nextAddressBar("Unified", false)).toBe("TopBar")

		expect(nextAddressBar("Sidebar", true)).toBe("TopBar")
		expect(nextAddressBar("TopBar", true)).toBe("Unified")
		expect(nextAddressBar("Unified", true)).toBe("Sidebar")
	})
})
