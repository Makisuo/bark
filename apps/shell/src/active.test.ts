import { describe, expect, it } from "vitest"
import { activeUsage, dayOf } from "./active.ts"

const flags = (last: string | null, today: string) => activeUsage(last, today)?.attributes

describe("activeUsage", () => {
	it("goes once a day", () => {
		expect(activeUsage("2026-12-06", "2026-12-06")).toBeUndefined()
		expect(activeUsage("2026-12-05", "2026-12-06")?.name).toBe("app_active")
	})

	it("counts an install's first day as new for the week and the month", () => {
		expect(flags(null, "2026-12-06")).toEqual({ new_week: true, new_month: true })
	})

	it("counts a week from Monday, as ISO does", () => {
		// 2026-12-07 is a Monday.
		expect(flags("2026-12-06", "2026-12-07")).toEqual({ new_week: true, new_month: false })
		expect(flags("2026-12-07", "2026-12-13")).toEqual({ new_week: false, new_month: false })
	})

	it("counts a new month when the week runs across it", () => {
		// 2026-12-30 and 2027-01-01 are a Wednesday and a Friday of one week.
		expect(flags("2026-12-30", "2027-01-01")).toEqual({ new_week: false, new_month: true })
	})

	it("reads the day in UTC", () => {
		expect(dayOf(new Date("2026-12-06T23:59:59.000Z"))).toBe("2026-12-06")
	})

	it("treats a corrupt saved day as a first day instead of throwing", () => {
		expect(flags("not-a-date", "2026-12-06")).toEqual({ new_week: true, new_month: true })
		expect(flags("2026-02-31", "2026-12-06")).toEqual({ new_week: true, new_month: true })
	})
})
