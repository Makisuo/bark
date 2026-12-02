import { describe, expect, it } from "vitest"
import { normalizeRef } from "./index.ts"
import { socketPath } from "./paths.ts"

describe("socketPath", () => {
	it("keeps the socket in the profile when the path is short enough", () => {
		expect(socketPath("/Users/a/Bark", "darwin")).toBe("/Users/a/Bark/Control/bark.sock")
	})

	it("moves a long profile's socket to its own directory under the temp directory", () => {
		const long = `/private/tmp/${"x".repeat(120)}/profile`
		const path = socketPath(long, "darwin")
		expect(path.startsWith(long)).toBe(false)
		expect(Buffer.byteLength(path)).toBeLessThan(104)
		expect(socketPath(long, "darwin")).toBe(path)
	})

	it("gives two profiles different sockets", () => {
		const long = (name: string) => `/private/tmp/${"x".repeat(120)}/${name}`
		expect(socketPath(long("a"), "darwin")).not.toBe(socketPath(long("b"), "darwin"))
	})
})

describe("normalizeRef", () => {
	it("reads @e12 and e12 as the same ref", () => {
		expect(normalizeRef("@e12")).toBe(normalizeRef(" e12 "))
	})
})
