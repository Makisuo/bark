import { describe, expect, it } from "vitest"
import { CHIME_RATE, type Chime, INTRO_BEATS, renderChime } from "./chime.ts"

const chime = renderChime()

/** How loud both channels are over `length` seconds from `from`. */
const loudness = ({ left, right }: Chime, from: number, length: number) => {
	const start = Math.round(from * CHIME_RATE)
	const end = Math.round((from + length) * CHIME_RATE)
	let sum = 0
	for (let frame = start; frame < end; frame++) sum += (left[frame] ?? 0) ** 2 + (right[frame] ?? 0) ** 2
	return Math.sqrt(sum / (2 * (end - start)))
}

describe("renderChime", () => {
	it("is silent until the first beat", () => {
		expect(loudness(chime, 0, INTRO_BEATS.dot)).toBe(0)
	})

	it("strikes a note on every beat of the animation", () => {
		const { dot, counter, stem, bloom, wordmark } = INTRO_BEATS
		for (const beat of [dot, counter, stem, bloom, wordmark]) {
			// A strike is louder than whatever was still ringing just before it.
			expect(loudness(chime, beat, 0.03)).toBeGreaterThan(loudness(chime, beat - 0.03, 0.03) * 1.25)
		}
	})

	it("swells again as the window opens, and has died away by its end", () => {
		const before = loudness(chime, INTRO_BEATS.reveal - 0.3, 0.2)
		const opening = loudness(chime, INTRO_BEATS.reveal + 0.1, 0.2)
		expect(opening).toBeGreaterThan(before)
		expect(loudness(chime, chime.left.length / CHIME_RATE - 0.05, 0.05)).toBeLessThan(opening / 100)
	})

	it("never reaches full scale, where it would clip", () => {
		const loudest = (samples: Float32Array) =>
			samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0)
		const peak = Math.max(loudest(chime.left), loudest(chime.right))
		expect(peak).toBeGreaterThan(0.3)
		expect(peak).toBeLessThan(0.9)
	})
})
