import { describe, expect, it } from "vitest"
import { makeGate, startupFailureMessage } from "./failures.ts"

describe("makeGate", () => {
	it("lets the first few through and none after", () => {
		const gate = makeGate(2)
		expect([gate(), gate(), gate(), gate()]).toEqual([true, true, false, false])
	})
})

describe("startupFailureMessage", () => {
	it("says where the details are when they were written, and only that it failed when not", () => {
		expect(startupFailureMessage("/logs/startup-error.log")).toContain("/logs/startup-error.log")
		expect(startupFailureMessage(undefined)).not.toContain("written")
	})
})
