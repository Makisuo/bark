import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

// Compiling the check takes seconds, and more on a busy Mac.
describe.runIf(process.platform === "darwin")("Bark's window as its own app", { timeout: 30_000 }, () => {
	let dir = ""
	let check = ""
	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), "bark-own-app-"))
		check = join(dir, "check")
		const mac = join(import.meta.dirname, "../../native/macos")
		execFileSync("swiftc", [
			"-parse-as-library",
			join(mac, "OwnApp.swift"),
			join(mac, "tests/OwnAppCheck.swift"),
			"-o",
			check,
		])
	}, 60_000)
	afterAll(() => rmSync(dir, { recursive: true, force: true }))

	/** Each start of the window's process, and the line it then heard from its parent. */
	const starts = (as: "launcher" | "window") => {
		const said = execFileSync(check, [as], {
			encoding: "utf8",
			input: "a line\n",
			env: { ...process.env, BARK_OWN_APP: "1" },
		})
		const lines = said.trim().split("\n")
		return {
			heard: lines.at(-1),
			pids: lines.slice(0, -1).map((line) => line.split(" ", 1)[0]),
			first: lines[0],
			last: lines.at(-2),
		}
	}

	it("answers for itself in the same process, with the pipes its parent gave it", () => {
		const { heard, pids, last } = starts("window")
		expect(pids).toHaveLength(2)
		expect(new Set(pids).size).toBe(1)
		expect(last).toContain("answers to itself")
		expect(heard).toBe("heard a line")
	})

	// macOS charges a process to the launcher that started it, and refuses it the local network once that has
	// gone, though it then names the process itself as the one responsible.
	it("becomes its own app after the launcher that started it has gone", () => {
		const { heard, pids, first } = starts("launcher")
		// So asking macOS whether the step is needed would skip it here, where it is.
		expect(first).toContain("answers to itself")
		expect(pids).toHaveLength(2)
		expect(new Set(pids).size).toBe(1)
		expect(heard).toBe("heard a line")
	})
})
