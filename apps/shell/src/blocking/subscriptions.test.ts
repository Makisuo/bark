import { describe, expect, it } from "vitest"
import { dueSubscriptions, STALE_AT_LAUNCH, STALE_WHILE_RUNNING } from "./subscriptions.ts"

const now = 1_800_000_000_000
const hour = 60 * 60 * 1000

describe("list updates", () => {
	it("downloads a list that is on and missing, and none that is off or unknown", () => {
		expect(dueSubscriptions(["easylist", "not-a-list"], new Map(), now, "Launch")).toEqual(["easylist"])
		expect(dueSubscriptions([], new Map([["easylist", 0]]), now, "Launch")).toEqual([])
	})

	it("updates a day-old copy at launch, but waits a week while Bark runs", () => {
		const fetched = new Map([
			["easylist", now - STALE_AT_LAUNCH],
			["easyprivacy", now - STALE_AT_LAUNCH + hour],
		])
		const enabled = ["easylist", "easyprivacy"]
		expect(dueSubscriptions(enabled, fetched, now, "Launch")).toEqual(["easylist"])
		expect(dueSubscriptions(enabled, fetched, now, "Running")).toEqual([])
		expect(dueSubscriptions(enabled, fetched, now + STALE_WHILE_RUNNING, "Running")).toEqual(enabled)
	})

	it("updates a copy dated after now, as from a clock that was set back", () => {
		expect(dueSubscriptions(["easylist"], new Map([["easylist", now + hour]]), now, "Running")).toEqual([
			"easylist",
		])
	})
})
