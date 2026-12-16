import { describe, expect, it } from "vitest"
import { backStep } from "./back-to-referrer.ts"

const tab = { canGoBack: false, hasReferrer: true, today: true, inSplit: false }

describe("backStep", () => {
	it("goes back in the page while it can, then to the tab the link came from", () => {
		expect(backStep({ ...tab, canGoBack: true })).toBe("History")
		expect(backStep(tab)).toBe("Referrer")
	})

	it("does nothing with no referrer left, in a Favorite or Pinned tab, or in a split", () => {
		expect(backStep({ ...tab, hasReferrer: false })).toBe("None")
		expect(backStep({ ...tab, today: false })).toBe("None")
		expect(backStep({ ...tab, inSplit: true })).toBe("None")
	})
})
