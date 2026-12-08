import { describe, expect, it } from "vitest"
import { dockIconFile } from "./app-icon.ts"

describe("dockIconFile", () => {
	it("shows an alternate's picture whatever the appearance", () => {
		expect(dockIconFile({ icon: "GoldOnyx", scheme: "Dark", changed: false, packaged: true })).toBe(
			"GoldOnyx.png",
		)
		expect(dockIconFile({ icon: "Holo", scheme: "Light", changed: true, packaged: false })).toBe(
			"Holo.png",
		)
	})

	it("leaves a packaged Bark's own icon to its bundle until another was shown", () => {
		expect(dockIconFile({ icon: "Default", scheme: "Light", changed: false, packaged: true })).toBeNull()
	})

	it("puts Bark's own back as a picture in the system's appearance once another was shown", () => {
		expect(dockIconFile({ icon: "Default", scheme: "Dark", changed: true, packaged: true })).toBe(
			"Default-Dark.png",
		)
		expect(dockIconFile({ icon: "Default", scheme: "Light", changed: true, packaged: true })).toBe(
			"Default-Light.png",
		)
	})

	it("always sets Bark's own when run as Electron's own app", () => {
		expect(dockIconFile({ icon: "Default", scheme: "Light", changed: false, packaged: false })).toBe(
			"Default-Light.png",
		)
	})
})
