import { describe, expect, it } from "vitest"
import { enginesFor, smokeEnvironment, smokeOptions } from "./smoke-options.ts"

describe("smoke options", () => {
	it("makes every check when none is asked for", () => {
		expect(smokeEnvironment(["--smoke", "--headless"])).toEqual({})
		expect(smokeOptions({})).toBeUndefined()
	})

	it("passes the checks and times asked for to the run", () => {
		const env = smokeEnvironment(["--smoke", "--only", "checkUndo,checkPrint", "--times", "5"])
		expect(smokeOptions(env)).toEqual({ only: new Set(["checkUndo", "checkPrint"]), times: 5 })
	})

	it("runs only the engines that have a check asked for", () => {
		const run = (only: string) => {
			const options = smokeOptions({ BARK_SMOKE_ONLY: only })
			return options && enginesFor(["chromium", "webkit"], options)
		}
		expect(run("checkPrint")).toEqual(["webkit"])
		expect(run("checkPrint,checkWidevine")).toEqual(["chromium", "webkit"])
	})

	it.each([
		[["--smoke", "--only", "checkNothing"], "no checkNothing"],
		[["--smoke", "--only"], "--only needs a value"],
		[["--smoke", "--times", "3"], "--times goes with --only"],
		[["--only", "checkUndo"], "--only goes with --smoke"],
		[["--smoke", "--only", "checkUndo", "--times", "0"], "from 1 to 100"],
		[["--smoke", "--only", "window", "--times", "2"], "does not repeat window"],
	])("refuses %j before anything is built", (args, message) => {
		expect(() => smokeEnvironment(args)).toThrow(message)
	})
})
