import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { intrudersIn } from "../src/engine/trial/invariants.ts"
import { announce, launchMode } from "./headless.ts"

describe("launchMode", () => {
	it("shows a person's run from a terminal", () => {
		const mode = launchMode([], {}, true)
		expect(mode.headless).toBe(false)
		expect(announce(mode)).toContain("--headless")
	})

	it("hides a run from no terminal, as agents and scripts start one", () => {
		expect(launchMode([], {}, false)).toMatchObject({ headless: true, reason: "run from no terminal" })
	})

	it("hides a run an agent starts, even from a terminal", () => {
		expect(launchMode([], { CLAUDECODE: "1" }, true).headless).toBe(true)
		expect(launchMode([], { CI: "true" }, true).headless).toBe(true)
		expect(launchMode([], { CI: "" }, true).headless).toBe(false)
	})

	it("hides a smoke run, a fuzz run too, from a terminal too", () => {
		expect(launchMode(["--smoke"], {}, true)).toMatchObject({ headless: true, args: ["--smoke"] })
		expect(launchMode(["--fuzz", "--seed", "7"], {}, true)).toMatchObject({
			headless: true,
			args: ["--fuzz", "--seed", "7"],
		})
	})

	it("shows any run asked to be visible, and takes the flag out of its arguments", () => {
		expect(launchMode(["--smoke", "--visible"], { CLAUDECODE: "1" }, false)).toMatchObject({
			headless: false,
			args: ["--smoke"],
		})
		expect(launchMode(["--smoke"], { BARK_VISIBLE: "1" }, false).headless).toBe(false)
	})

	it("hides any run asked to be headless", () => {
		expect(launchMode(["https://example.com/", "--headless"], {}, true)).toMatchObject({
			headless: true,
			args: ["https://example.com/"],
		})
		expect(launchMode([], { BARK_HEADLESS: "1" }, true).headless).toBe(true)
	})
})

describe.runIf(process.platform === "darwin")("a headless process's windows", () => {
	let dir = ""
	let check = ""
	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), "bark-headless-"))
		check = join(dir, "check")
		const mac = join(import.meta.dirname, "../native/macos")
		const sources = [join(mac, "Headless.swift"), join(mac, "tests/HeadlessCheck.swift")]
		execFileSync("swiftc", ["-parse-as-library", ...sources, "-o", check])
	}, 120_000)
	afterAll(() => rmSync(dir, { recursive: true, force: true }))

	/** What one of the check's cases printed, and what the native side said meanwhile, stacks left out. */
	const run = (what: string) => {
		const ran = spawnSync(check, [what], {
			encoding: "utf8",
			env: { ...process.env, BARK_HEADLESS: "1" },
		})
		expect(ran.status).toBe(0)
		return {
			printed: ran.stdout.trim().split("\n"),
			said: ran.stderr.split("\n").filter((line) => line.startsWith("Headless: ")),
		}
	}

	it("are ordered in without asking AppKit to make them key, and no app is made active", () => {
		expect(run("key").printed).toEqual(["front"])
	}, 30_000)

	it("are clear and click-through when app-modal, as an alert of CEF's own is, and said", () => {
		const { printed, said } = run("modal")
		expect(printed).toEqual(["alert 0.0 true", "modal true 0.0 true"])
		expect(intrudersIn(said)).toEqual(["an app-modal window nobody can answer came up: Unseen"])
	}, 30_000)

	it("are hidden again, and said once, when something shows one", () => {
		const { printed, said } = run("shown")
		expect(printed).toEqual(["before 1.0", "after 0.0 true"])
		expect(intrudersIn(said)).toEqual(["a window a person could see or click came up: Unseen"])
	}, 30_000)
})
