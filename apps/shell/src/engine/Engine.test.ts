import { describe, expect, it } from "vitest"
import { openWindowAnswer } from "./Engine.ts"

describe("openWindowAnswer", () => {
	it("opens no window for a page whose owner never said", () => {
		expect(openWindowAnswer({}, "https://example.com/", "NewWindow")).toBe("Deny")
		expect(openWindowAnswer({ keyDown: () => false }, "https://example.com/", "ForegroundTab")).toBe(
			"Deny",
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
