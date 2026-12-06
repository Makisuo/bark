import { ShotOverlay } from "@bark/control"
import { describe, expect, it } from "vitest"
import { type Cast, overlayOf } from "./overlays.ts"

const cast = (overrides: Partial<Cast>): Cast => ({
	kind: "palm",
	mode: "shade",
	strength: 1,
	width: 1600,
	height: 900,
	unit: 1,
	...overrides,
})

const scenes = ShotOverlay.literals.filter((kind) => kind !== "none")

describe("overlayOf", () => {
	it("draws nothing for none, or at no strength", () => {
		expect(overlayOf(cast({ kind: "none" }))).toBe("")
		expect(overlayOf(cast({ strength: 0 }))).toBe("")
	})

	it("draws every scene the same way twice", () => {
		for (const kind of scenes) {
			const drawn = overlayOf(cast({ kind }))
			expect(drawn).not.toBe("")
			expect(overlayOf(cast({ kind }))).toBe(drawn)
		}
	})

	it("darkens as shade and only brightens as light", () => {
		for (const kind of scenes) {
			expect(overlayOf(cast({ kind, mode: "light" }))).not.toContain("mix-blend-mode:multiply")
			expect(overlayOf(cast({ kind, mode: "light" }))).toMatch(/mix-blend-mode:(screen|soft-light)/)
		}
		expect(overlayOf(cast({ kind: "palm", mode: "shade" }))).toContain("mix-blend-mode:multiply")
	})

	it("is heavier the stronger it is", () => {
		const opacity = (strength: number) =>
			Number(/opacity:([\d.]+)/.exec(overlayOf(cast({ kind: "stripes", strength })))?.[1])
		expect(opacity(2)).toBeCloseTo(opacity(1) * 2, 3)
	})

	it("draws no number that is not one", () => {
		for (const kind of scenes)
			expect(overlayOf(cast({ kind, width: 1080, height: 1920 }))).not.toContain("NaN")
	})
})
