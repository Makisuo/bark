import { APP_ICONS, ARCHIVE_AFTER } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { steppedChoice } from "./SheetControls.ts"

describe("sheet radio groups", () => {
	it("wraps around the archive times in both directions", () => {
		expect(steppedChoice(ARCHIVE_AFTER, "30Days", "ArrowRight")).toBe("12Hours")
		expect(steppedChoice(ARCHIVE_AFTER, "12Hours", "ArrowLeft")).toBe("30Days")
	})

	it("follows the displayed app icon order and leaves other keys to the sheet", () => {
		const icons = APP_ICONS.map(({ id }) => id)
		expect(steppedChoice(icons, "Gold", "ArrowDown")).toBe("GoldOnyx")
		expect(steppedChoice(icons, "Gold", "ArrowUp")).toBe("Default")
		expect(steppedChoice(icons, "Gold", "Tab")).toBeUndefined()
		expect(steppedChoice(icons, "Gold", "Escape")).toBeUndefined()
	})
})
