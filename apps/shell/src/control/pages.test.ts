import { Effect, Exit } from "effect"
import { describe, expect, it } from "vitest"
import { evaluatedJson } from "./pages.ts"

const json = (value: unknown) => Effect.runSync(Effect.exit(evaluatedJson(value)))

describe("evaluatedJson", () => {
	it("gives a plain value as JSON", () => {
		expect(json({ title: "Bark", tabs: [1, 2] })).toEqual(Exit.succeed('{"title":"Bark","tabs":[1,2]}'))
	})

	it("says undefined for what JSON leaves out", () => {
		expect(json(undefined)).toEqual(Exit.succeed("undefined"))
		expect(json(() => 1)).toEqual(Exit.succeed("undefined"))
	})

	it("fails as a page error for a BigInt or a cycle, without throwing", () => {
		const cycle: Record<string, unknown> = {}
		cycle.self = cycle
		for (const value of [10n, cycle]) {
			const error = Effect.runSync(Effect.flip(evaluatedJson(value)))
			expect(error.reason).toBe("PageError")
			expect(error.message).toContain("cannot be sent as JSON")
		}
	})
})
