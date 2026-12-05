import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { normalizeRef } from "./index.ts"
import { AgentChoiceJson, agentControlOn, socketDirProblem, socketPath, socketPid } from "./paths.ts"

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

describe("socketPath on Windows", () => {
	it("names a pipe no other user can guess, unique to the process", () => {
		const path = socketPath("C:\\Users\\a\\Bark", 7, "win32", "0f1e")
		expect(path.startsWith("\\\\.\\pipe\\bark-")).toBe(true)
		expect(path.endsWith("-7-0f1e")).toBe(true)
		expect(socketPath("C:\\Users\\a\\Bark", 7, "win32")).not.toBe(
			socketPath("C:\\Users\\a\\Bark", 7, "win32"),
		)
	})
})

describe("socketDirProblem", () => {
	const own = { isDirectory: true, isSymbolicLink: false, uid: 501, mode: 0o40700 }

	it("trusts a directory of the user's own that only they can enter", () => {
		expect(socketDirProblem(own, 501)).toBeNull()
	})

	it("refuses one someone else made, could enter, or points to elsewhere", () => {
		expect(socketDirProblem({ ...own, uid: 502 }, 501)).toBe("belongs to another user")
		expect(socketDirProblem({ ...own, mode: 0o40755 }, 501)).toBe("can be entered by other users")
		expect(socketDirProblem({ ...own, isSymbolicLink: true }, 501)).toBe("is a link")
		expect(socketDirProblem({ ...own, isDirectory: false }, 501)).toBe("is not a directory")
	})
})

describe("agentControlOn", () => {
	const write = Schema.encodeSync(AgentChoiceJson)

	it("is off until the user turns it on", () => {
		expect(agentControlOn(undefined)).toBe(false)
		expect(agentControlOn("not json")).toBe(false)
		expect(agentControlOn(write({ enabled: false }))).toBe(false)
		expect(agentControlOn(write({ enabled: true }))).toBe(true)
	})
})

describe("normalizeRef", () => {
	it("reads @e12 and e12 as the same ref", () => {
		expect(normalizeRef("@e12")).toBe(normalizeRef(" e12 "))
	})
})
