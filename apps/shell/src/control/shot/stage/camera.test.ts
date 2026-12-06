import * as THREE from "three"
import { describe, expect, it } from "vitest"
import { viewOf } from "../layout.ts"
import { blurAt, pinholesOf, seenBy, sightOf, turnOf } from "./camera.ts"

const spec = { width: 1600, height: 900, origin: { x: 700, y: 420 }, eye: 2400, focus: 0, aperture: 60 }
const TURNS = [
	{ x: 0, y: 0, z: 0 },
	{ x: 46, y: 0, z: -30 },
	{ x: 4, y: -24, z: 1 },
	{ x: -22, y: 31, z: 12 },
]
const POINTS: ReadonlyArray<readonly [number, number, number]> = [
	[0, 0, 0],
	[400, -250, 0],
	[-380, 310, -60],
	[120, 90, 45],
]

/** A point the page has at (x, y, z) from the model's middle, turned, in the stage's own terms. */
const staged = (turn: (typeof TURNS)[number], [x, y, z]: readonly [number, number, number]) =>
	new THREE.Vector3(x, -y, z).applyMatrix4(turnOf(turn))

describe("the stage's camera", () => {
	it("sees every point where the page's CSS draws it", () => {
		for (const turn of TURNS) {
			const view = viewOf({ ...turn, distance: 1 }, spec.eye)
			for (const point of POINTS) {
				const [x, y] = seenBy(sightOf(spec), spec, staged(turn, point))
				const [cssX, cssY] = view.seen(...point)
				expect(x).toBeCloseTo(spec.origin.x + cssX, 6)
				expect(y).toBeCloseTo(spec.origin.y + cssY, 6)
			}
		}
	})

	it("keeps what is at the focused depth still, whichever pinhole it is seen through", () => {
		const focused = { ...spec, focus: 140 }
		const point = new THREE.Vector3(300, -120, 140)
		const middle = seenBy(sightOf(focused), focused, point)
		for (const lens of [
			[60, 0],
			[-35, 48],
			[0, -60],
		] as const) {
			const [x, y] = seenBy(sightOf(focused, lens), focused, point)
			expect(x).toBeCloseTo(middle[0], 6)
			expect(y).toBeCloseTo(middle[1], 6)
		}
	})

	it("slides what is off the focused depth by as much as it is said to be blurred", () => {
		for (const depth of [-300, -40, 90, 260]) {
			const point = new THREE.Vector3(-200, 150, depth)
			const middle = seenBy(sightOf(spec), spec, point)
			const edge = seenBy(sightOf(spec, [spec.aperture, 0]), spec, point)
			expect(Math.hypot(edge[0] - middle[0], edge[1] - middle[1])).toBeCloseTo(blurAt(spec, depth), 6)
		}
	})

	it("moves the picture by the nudge it is given", () => {
		const point = new THREE.Vector3(50, 60, 0)
		const [x, y] = seenBy(sightOf(spec), spec, point)
		const [nudgedX, nudgedY] = seenBy(sightOf(spec, [0, 0], [0.25, -0.4]), spec, point)
		expect(nudgedX - x).toBeCloseTo(-0.25, 6)
		expect(nudgedY - y).toBeCloseTo(-0.4, 6)
	})
})

describe("pinholesOf", () => {
	it("starts at the middle of the opening and stays inside it", () => {
		const holes = pinholesOf(64, 30)
		expect(holes).toHaveLength(64)
		expect(holes[0]).toEqual([0, 0])
		expect(Math.max(...holes.map(([x, y]) => Math.hypot(x, y)))).toBeCloseTo(30, 6)
	})

	it("is the one pinhole of a lens that is shut", () => {
		expect(pinholesOf(20, 0).every(([x, y]) => x === 0 && y === 0)).toBe(true)
	})
})
