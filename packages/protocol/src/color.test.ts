import { describe, expect, it } from "vitest"
import { backdropFor, hexOfHsl, hslOfHex, modeOf, withMode } from "./color.ts"
import { type Backdrop, DEFAULT_THEME, ThemeLook } from "./theme.ts"

const pale: Backdrop = { colors: ["#f8e2cf", "#c8caff"], intensity: 0.8, grain: 0.3, scheme: "Light" }

describe("hsl", () => {
	it("round-trips a colour", () => {
		for (const color of ["#26456b", "#f25e6b", "#000000", "#ffffff"] as const)
			expect(hexOfHsl(hslOfHex(color))).toBe(color)
	})
})

describe("backdropFor", () => {
	it("keeps colours that already suit the mode", () => {
		expect(backdropFor(pale, "Light")).toEqual(pale)
	})

	it("deepens a light backdrop's colours for dark mode, keeping their hue", () => {
		const dark = backdropFor(pale, "Dark")
		expect(dark.scheme).toBe("Dark")
		expect(dark.intensity).toBe(0.8)
		dark.colors.forEach((color, index) => {
			expect(hslOfHex(color).l).toBeLessThanOrEqual(0.27)
			expect(hslOfHex(color).h).toBeCloseTo(hslOfHex(pale.colors[index] ?? "#000000").h, -1)
		})
	})
})

describe("withMode", () => {
	it("makes a fixed theme follow the system with Auto, and fixes it again with Light or Dark", () => {
		const auto = withMode(DEFAULT_THEME, pale, "Auto")
		expect(modeOf(auto)).toBe("Auto")
		expect(auto.look).toEqual(
			ThemeLook.cases.Adaptive.make({ light: pale, dark: backdropFor(pale, "Dark") }),
		)
		expect(modeOf(withMode(auto, pale, "Dark"))).toBe("Dark")
		expect(modeOf(withMode(auto, pale, "Light"))).toBe("Light")
	})
})
