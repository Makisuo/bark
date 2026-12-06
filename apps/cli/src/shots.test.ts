import { Result } from "effect"
import { describe, expect, it } from "vitest"
import { formatFor, savedLine } from "./shots.ts"

describe("formatFor", () => {
	it("goes by the file's name, and is PNG with no file", () => {
		expect(Result.getOrThrow(formatFor("launch.JPG", undefined))).toBe("jpeg")
		expect(Result.getOrThrow(formatFor("a/b/launch.webp", undefined))).toBe("webp")
		expect(Result.getOrThrow(formatFor(undefined, undefined))).toBe("png")
		expect(Result.getOrThrow(formatFor(undefined, "webp"))).toBe("webp")
	})

	it("saves only under a picture's name", () => {
		for (const file of ["/Users/me/.ssh/config", "notes.txt", "shot.gif", "shot"])
			expect(Result.isFailure(formatFor(file, undefined))).toBe(true)
	})

	it("refuses a format the file's name does not say", () => {
		expect(Result.isFailure(formatFor("shot.png", "jpeg"))).toBe(true)
		expect(Result.getOrThrow(formatFor("shot.jpeg", "jpeg"))).toBe("jpeg")
	})
})

describe("savedLine", () => {
	it("says the size in pixels and on disk", () => {
		expect(savedLine({ width: 3200, height: 1800, format: "png", bytes: 2_202_009, cut: false })).toBe(
			"3200×1800 png, 2.1 MB",
		)
		expect(savedLine({ width: 1600, height: 900, format: "jpeg", bytes: 180_000, cut: false })).toBe(
			"1600×900 jpeg, 176 kB",
		)
	})

	it("says when the page was cut", () => {
		expect(savedLine({ width: 1, height: 1, format: "png", bytes: 1, cut: true })).toContain("cut")
	})
})
