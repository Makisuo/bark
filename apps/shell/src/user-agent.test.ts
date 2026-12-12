import { describe, expect, it } from "vitest"
import { chromeUserAgent } from "./user-agent.ts"

describe("chromeUserAgent", () => {
	it("drops only the Electron token and keeps Bark and Chrome", () => {
		const electron =
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Bark/0.1.0 Chrome/142.0.7444.59 Electron/45.5.0 Safari/537.36"
		expect(chromeUserAgent(electron)).toBe(
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Bark/0.1.0 Chrome/142.0.7444.59 Safari/537.36",
		)
	})
})
