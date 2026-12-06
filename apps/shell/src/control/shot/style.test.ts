import { DEVICES } from "@bark/control"
import { Result } from "effect"
import { describe, expect, it } from "vitest"
import { deviceNamed, hostOf, kindOn, styleOf } from "./style.ts"

const page = { kind: "page", url: "https://www.example.com/pricing" } as const

describe("styleOf", () => {
	it("frames a page in a browser with its host, on twitter's canvas", () => {
		const { style, scale } = Result.getOrThrow(styleOf({}, page))
		expect(style.frame).toBe("browser")
		expect(style.title).toBe("example.com")
		expect(style.canvas).toEqual({ width: 1600, height: 900 })
		expect(style.background).toBe("auto")
		expect(scale).toBe(2)
	})

	it("frames by what was pictured when no frame is named", () => {
		const frameFor = (kind: "phone" | "tablet" | "piece") =>
			Result.getOrThrow(styleOf({ frame: "auto" }, { kind, url: "" })).style.frame
		expect(frameFor("phone")).toBe("phone")
		expect(frameFor("tablet")).toBe("tablet")
		expect(frameFor("piece")).toBe("none")
	})

	it("photographs a shot turned in space or in a laptop, and leaves one facing the eye as drawn", () => {
		const lensOf = (look: Parameters<typeof styleOf>[0]) =>
			Result.getOrThrow(styleOf(look, page)).style.lens
		expect(lensOf({})).toBe("none")
		expect(lensOf({ rotate: 8 })).toBe("none")
		expect(lensOf({ tilt: "iso-left" })).toBe("portrait")
		expect(lensOf({ frame: "laptop" })).toBe("portrait")
		expect(lensOf({ tilt: "iso-left", lens: "none" })).toBe("none")
		expect(lensOf({ lens: "macro" })).toBe("macro")
	})

	it("keeps the frame and title asked for", () => {
		const { style } = Result.getOrThrow(styleOf({ frame: "window", title: "Settings" }, page))
		expect(style.frame).toBe("window")
		expect(style.title).toBe("Settings")
	})

	it("turns percentages into shares", () => {
		const { style } = Result.getOrThrow(styleOf({ zoom: 150, noise: 40, shadowStrength: 50 }, page))
		expect(style.zoom).toBe(1.5)
		expect(style.noise).toBe(0.4)
		expect(style.shadowStrength).toBe(0.5)
	})

	it("says everything that is wrong at once", () => {
		const problem = Result.getOrThrow(
			Result.flip(
				styleOf({ canvas: "billboard", padding: 80, scale: 9, background: "url(x.png)" }, page),
			),
		)
		expect(problem).toContain("No background url(x.png)")
		expect(problem).toContain("billboard")
		expect(problem).toContain("padding is 0 to 45, not 80")
		expect(problem).toContain("scale is 1 to 3, not 9")
	})
})

describe("hostOf", () => {
	it("is the host without www, and nothing for what is not a URL", () => {
		expect(hostOf("https://www.example.com/a?b=c")).toBe("example.com")
		expect(hostOf("http://localhost:3000/")).toBe("localhost:3000")
		expect(hostOf("")).toBe("")
	})
})

describe("deviceNamed", () => {
	it("knows the presets, and takes a viewport of one's own at two pixels to the point", () => {
		expect(deviceNamed("iphone")?.name).toBe("mobile")
		expect(deviceNamed("1280x800")).toEqual({
			name: "1280x800",
			width: 1280,
			height: 800,
			pixelRatio: 2,
			mobile: false,
		})
	})

	it("knows no other name, and no viewport too large to render", () => {
		expect(deviceNamed("nokia")).toBeUndefined()
		expect(deviceNamed("9000x900")).toBeUndefined()
	})
})

describe("kindOn", () => {
	it("gives an upright phone and a tablet their frames, and a phone on its side none", () => {
		expect(kindOn(DEVICES.mobile, false)).toBe("phone")
		expect(kindOn(DEVICES["mobile-landscape"], false)).toBe("piece")
		expect(kindOn(DEVICES["tablet-landscape"], false)).toBe("tablet")
		expect(kindOn(DEVICES.laptop, false)).toBe("page")
	})

	it("puts a whole page in no device: it is many screens long", () => {
		expect(kindOn(DEVICES.mobile, true)).toBe("piece")
		expect(kindOn(DEVICES.tablet, true)).toBe("piece")
		expect(kindOn(DEVICES.laptop, true)).toBe("page")
	})
})
