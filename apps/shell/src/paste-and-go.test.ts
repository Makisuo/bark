import { describe, expect, it } from "vitest"
import { pasteLine } from "./paste-and-go.ts"

describe("Paste and Go", () => {
	it("opens the clipboard's text on one line", () => {
		expect(pasteLine("  https://example.com/\n")).toBe("https://example.com/")
		expect(pasteLine("effect\n  schema\tdocs")).toBe("effect schema docs")
	})

	it("opens nothing for an empty clipboard or text longer than an address", () => {
		expect(pasteLine(undefined)).toBeNull()
		expect(pasteLine(" \n\t")).toBeNull()
		expect(pasteLine("x".repeat(2049))).toBeNull()
		expect(pasteLine("x".repeat(2048))).toHaveLength(2048)
	})
})
