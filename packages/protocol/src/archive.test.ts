import { describe, expect, it } from "vitest"
import { LITTLE_ARC_ARCHIVE_AFTER, littleArcArchiveAfterLabel, littleArcExpired } from "./archive.ts"

const HOUR = 60 * 60 * 1000
const opened = Date.UTC(2026, 11, 16, 9)

describe("littleArcExpired", () => {
	it("archives a Little Arc left alone for as long as the setting says", () => {
		const alone = { lastUsed: opened, focused: false }
		expect(littleArcExpired(alone, "6Hours", opened + 6 * HOUR - 1)).toBe(false)
		expect(littleArcExpired(alone, "6Hours", opened + 6 * HOUR)).toBe(true)
		expect(littleArcExpired(alone, "1Hour", opened + HOUR)).toBe(true)
		expect(littleArcExpired(alone, "12Hours", opened + 11 * HOUR)).toBe(false)
	})

	it("keeps the Little Arc with the keyboard, however long it has been", () => {
		expect(littleArcExpired({ lastUsed: opened, focused: true }, "1Hour", opened + 48 * HOUR)).toBe(false)
	})

	it("offers 1, 6 and 12 hours, as Arc does", () => {
		expect(LITTLE_ARC_ARCHIVE_AFTER.map(littleArcArchiveAfterLabel)).toEqual([
			"1 hour",
			"6 hours",
			"12 hours",
		])
	})
})
