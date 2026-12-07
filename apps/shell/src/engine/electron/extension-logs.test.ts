import { describe, expect, it } from "vitest"
import { LOGS_KEPT, MESSAGE_CHARS, extensionOfUrl, makeExtensionLogs, workerLevel } from "./extension-logs.ts"

const DASHLANE = "fdjamakpfbbddfjaooikfcpapjohcfmg"
const entry = (message: string) =>
	({ level: "info", context: "worker", source: "", line: 1, message }) as const

describe("extensionOfUrl", () => {
	it("finds the extension of its own URLs only", () => {
		expect(extensionOfUrl(`chrome-extension://${DASHLANE}/background-service-worker.js`)).toBe(DASHLANE)
		expect(extensionOfUrl(`chrome-extension://${DASHLANE}`)).toBeUndefined()
		expect(extensionOfUrl("https://example.com/content.js")).toBeUndefined()
		expect(extensionOfUrl("")).toBeUndefined()
	})
})

describe("workerLevel", () => {
	it("names Electron's numbers, and calls an unknown one info", () => {
		expect([0, 1, 2, 3, 9].map(workerLevel)).toEqual(["debug", "info", "warning", "error", "info"])
	})
})

describe("makeExtensionLogs", () => {
	it("gives each extension's entries after the one asked for", () => {
		const logs = makeExtensionLogs(() => 42)
		logs.add(DASHLANE, entry("a"))
		logs.add("other", entry("b"))
		logs.add(DASHLANE, entry("c"))
		expect(logs.since(DASHLANE, 0).map(({ seq, message, time }) => [seq, message, time])).toEqual([
			[1, "a", 42],
			[3, "c", 42],
		])
		expect(logs.since(DASHLANE, 1).map(({ message }) => message)).toEqual(["c"])
		expect(logs.since("none", 0)).toEqual([])
	})

	it("keeps only the newest, and cuts long messages", () => {
		const logs = makeExtensionLogs()
		for (let index = 0; index <= LOGS_KEPT; index += 1) logs.add(DASHLANE, entry(String(index)))
		const kept = logs.since(DASHLANE, 0)
		expect(kept).toHaveLength(LOGS_KEPT)
		expect(kept[0]?.message).toBe("1")
		logs.add(DASHLANE, entry("x".repeat(MESSAGE_CHARS + 10)))
		expect(logs.since(DASHLANE, LOGS_KEPT + 1)[0]?.message).toHaveLength(MESSAGE_CHARS + 1)
	})
})
