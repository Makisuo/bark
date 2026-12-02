import { describe, expect, it } from "vitest"
import { pictureOut } from "./pictures.ts"

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 4])

describe("pictureOut", () => {
	it("takes pictures out of the value and leaves a mark where each was", () => {
		const result = pictureOut(
			{ home: png, shots: [{ device: "mobile", width: 393, height: 852, image: jpeg }] },
			[],
			12,
		)
		expect(JSON.parse(result.value)).toEqual({
			home: "[image 1]",
			shots: [{ device: "mobile", width: 393, height: 852, image: "[image 2]" }],
		})
		expect(result.images.map(({ label, format }) => [label, format])).toEqual([
			["home", "png"],
			["mobile 393×852", "jpeg"],
		])
	})

	it("passes plain values and logs through", () => {
		const result = pictureOut({ titles: ["a", "b"] }, ["opened 2 tabs"], 5)
		expect(JSON.parse(result.value)).toEqual({ titles: ["a", "b"] })
		expect(result.logs).toEqual(["opened 2 tabs"])
		expect(result.images).toEqual([])
	})

	it("says undefined when the script returned nothing, and cuts a huge value", () => {
		expect(pictureOut(undefined, [], 1).value).toBe("undefined")
		expect(pictureOut("x".repeat(100_000), [], 1).value).toContain("(cut: return less)")
	})
})
