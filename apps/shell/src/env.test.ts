import { Effect, Logger, Option } from "effect"
import { describe, expect, it } from "vitest"
import { agentControlOf, windowModeOf } from "./env.ts"

/** Runs `effect`, giving back its value and what it logged. */
const withLogs = <A>(effect: Effect.Effect<A>) => {
	const logged: Array<string> = []
	const logger = Logger.make(({ message }) => void logged.push(String(message)))
	const value = Effect.runSync(effect.pipe(Effect.provide(Logger.layer([logger]))))
	return { value, logged }
}

describe("windowModeOf", () => {
	it("shows the window when BARK_WINDOW is unset or empty, without a word", () => {
		for (const env of [{}, { BARK_WINDOW: "" }]) {
			const { value, logged } = withLogs(windowModeOf(env))
			expect(value).toBe("shown")
			expect(logged).toEqual([])
		}
	})

	it("reads the modes an agent's launch asks for", () => {
		expect(withLogs(windowModeOf({ BARK_WINDOW: "background" })).value).toBe("background")
		expect(withLogs(windowModeOf({ BARK_WINDOW: "hidden" })).value).toBe("hidden")
	})

	it("warns about a value it does not know and shows the window as if unset", () => {
		const { value, logged } = withLogs(windowModeOf({ BARK_WINDOW: "Hidden" }))
		expect(value).toBe("shown")
		expect(logged).toHaveLength(1)
	})
})

describe("agentControlOf", () => {
	it("leaves agent control to Settings when BARK_CONTROL is unset", () => {
		expect(Option.isNone(withLogs(agentControlOf({})).value)).toBe(true)
	})

	it("turns it on with 1 and off with 0", () => {
		expect(withLogs(agentControlOf({ BARK_CONTROL: "1" })).value).toEqual(Option.some(true))
		expect(withLogs(agentControlOf({ BARK_CONTROL: "0" })).value).toEqual(Option.some(false))
	})

	it("warns about a value it does not know and leaves it to Settings", () => {
		const { value, logged } = withLogs(agentControlOf({ BARK_CONTROL: "yes" }))
		expect(Option.isNone(value)).toBe(true)
		expect(logged).toHaveLength(1)
	})
})
