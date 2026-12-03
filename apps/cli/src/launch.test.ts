import { describe, expect, it } from "vitest"
import { bundleOf } from "./launch.ts"

describe("bundleOf", () => {
	it("finds the app a bundled bark is inside", () => {
		expect(bundleOf("/Applications/Bark.app/Contents/Resources/bark")).toBe("/Applications/Bark.app")
		expect(bundleOf("/Users/ada/Apps/My Bark.app/Contents/Resources/bark")).toBe(
			"/Users/ada/Apps/My Bark.app",
		)
	})

	it("finds none for a bark anywhere else", () => {
		expect(bundleOf("/usr/local/bin/bark")).toBeNull()
		expect(bundleOf("/Users/ada/bark/apps/cli/dist/bark")).toBeNull()
		expect(bundleOf("/Applications/Bark.app/Contents/MacOS/Bark")).toBeNull()
	})
})
