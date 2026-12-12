import { describe, expect, it } from "vitest"
import { openWindowAnswer } from "./Engine.ts"

describe("openWindowAnswer", () => {
	it("opens the window for a page whose owner never said, as a site's own popup asks", () => {
		expect(openWindowAnswer({}, "https://example.com/", "NewWindow")).toBe("Allow")
		expect(openWindowAnswer({ keyDown: () => false }, "https://example.com/", "ForegroundTab")).toBe(
			"Allow",
		)
	})

	it("answers as the page's owner says", () => {
		const onlyWindows = {
			openWindow: (_url: string, disposition: string) =>
				disposition === "NewWindow" ? "Allow" : "Deny",
		} as const
		expect(openWindowAnswer(onlyWindows, "https://example.com/", "NewWindow")).toBe("Allow")
		expect(openWindowAnswer(onlyWindows, "https://example.com/", "BackgroundTab")).toBe("Deny")
	})
})
