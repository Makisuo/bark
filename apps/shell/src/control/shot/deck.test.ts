import { describe, expect, it } from "vitest"
import { deckShadow, FOLD, reachOf } from "./deck.ts"
import { LAPTOP_TILTS, viewOf } from "./layout.ts"

const deck = { width: 1000, length: 700, thick: 40, corner: 20 }
const hinge = { y: 320, fold: FOLD }

describe("a laptop's deck", () => {
	it("hangs from the lid's foot and comes toward the eye", () => {
		const reach = reachOf(deck, hinge)
		expect(reach).toHaveLength(8)
		expect(reach[0]).toEqual([-500, 320, 0])
		const front = reach[2]
		expect(front?.[1]).toBeGreaterThan(320)
		expect(front?.[2]).toBeGreaterThan(600)
	})

	it("is seen from above at every tilt a laptop has, and never from underneath", () => {
		for (const turn of Object.values(LAPTOP_TILTS)) {
			const view = viewOf(turn, 4000, hinge)
			expect(view.faces([0, deck.length / 2, 0], [0, 0, 1])).toBe(true)
		}
	})

	it("casts its shadow from its underside, and none when there is none to cast", () => {
		const made = {
			...deck,
			origin: { x: 800, y: 300 },
			hinge,
			turn: LAPTOP_TILTS.none,
			eye: 4000,
			turnCss: "perspective(4000px)",
		}
		const cast = deckShadow(made, () => "0 4px 8px black")
		expect(cast.html).toContain("deckground")
		expect(cast.css).toContain(`rotateX(${FOLD}deg)`)
		expect(cast.css).toContain("translateZ(-40px)")
		expect(deckShadow(made, () => "")).toEqual({ html: "", css: "" })
	})
})
