import { describe, expect, it } from "vitest"
import { normalizeRef } from "./index.ts"
import { socketPath, socketPid } from "./paths.ts"

describe("socketPath", () => {
	it("keeps the socket in the profile when the path is short enough", () => {
		expect(socketPath("/Users/a/Bark", 42, "darwin")).toBe("/Users/a/Bark/Control/bark-42.sock")
	})

	it("moves a long profile's socket to its own directory under the temp directory", () => {
		const long = `/private/tmp/${"x".repeat(120)}/profile`
		const path = socketPath(long, 4194304, "darwin")
		expect(path.startsWith(long)).toBe(false)
		expect(Buffer.byteLength(path)).toBeLessThan(104)
		expect(socketPath(long, 4194304, "darwin")).toBe(path)
	})

	it("gives two profiles different sockets", () => {
		const long = (name: string) => `/private/tmp/${"x".repeat(120)}/${name}`
		expect(socketPath(long("a"), 1, "darwin")).not.toBe(socketPath(long("b"), 1, "darwin"))
	})

	it("gives each process of a profile its own socket, and reads the pid back", () => {
		const first = socketPath("/Users/a/Bark", 100, "darwin")
		expect(first).not.toBe(socketPath("/Users/a/Bark", 101, "darwin"))
		expect(socketPid("bark-100.sock")).toBe(100)
		expect(socketPid("notes.txt")).toBeNull()
	})
})

describe("normalizeRef", () => {
	it("reads @e12 and e12 as the same ref", () => {
		expect(normalizeRef("@e12")).toBe(normalizeRef(" e12 "))
	})
})
