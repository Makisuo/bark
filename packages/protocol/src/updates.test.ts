import { describe, expect, it } from "vitest"
import { type UpdateState, updateShown } from "./updates.ts"

const state = (status: UpdateState["status"], manual: boolean): UpdateState => ({
	version: "1.0.0",
	status,
	manual,
})

describe("updateShown", () => {
	it("shows a downloaded update whether or not the user asked for the check", () => {
		const ready = { _tag: "Ready" as const, version: "1.1.0" }
		expect(updateShown(state(ready, false))).toEqual(ready)
		expect(updateShown(state(ready, true))).toEqual(ready)
	})

	it("keeps a quiet check quiet until it has an update ready", () => {
		expect(updateShown(state({ _tag: "Checking" }, false))).toBeNull()
		expect(updateShown(state({ _tag: "Downloading" }, false))).toBeNull()
		expect(updateShown(state({ _tag: "Failed", message: "offline" }, false))).toBeNull()
	})

	it("says how a check the user asked for goes", () => {
		expect(updateShown(state({ _tag: "Checking" }, true))).toEqual({ _tag: "Checking" })
		expect(updateShown(state({ _tag: "UpToDate" }, true))).toEqual({ _tag: "UpToDate" })
		expect(updateShown(state({ _tag: "Idle" }, true))).toBeNull()
	})
})
