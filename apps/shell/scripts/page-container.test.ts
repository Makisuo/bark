import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

describe.runIf(process.platform === "darwin")("a Chromium page while Bark is hidden (⌘H)", () => {
	let dir = ""
	let check = ""
	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), "bark-page-container-"))
		check = join(dir, "check")
		const chromium = join(import.meta.dirname, "../native/chromium")
		const sources = [
			join(chromium, "PageContainer.swift"),
			join(chromium, "tests/PageContainerCheck.swift"),
		]
		execFileSync("swiftc", ["-parse-as-library", ...sources, "-o", check])
	}, 120_000)
	afterAll(() => rmSync(dir, { recursive: true, force: true }))

	const says = () => execFileSync(check, { encoding: "utf8" }).trim().split("\n")

	it("is hidden with it, unless an agent drives it, and has the keyboard again once Bark is back", () => {
		// The page in front, one behind it, and one an agent drives.
		expect(says().slice(0, 4)).toEqual([
			"in sight: shown hidden shown, keyboard true, returned 0",
			"app hidden: hidden hidden shown, keyboard false, returned 0",
			"changed: hidden hidden hidden, keyboard false, returned 0",
			"back: shown shown shown, keyboard true, returned 1",
		])
	}, 30_000)

	it("gives the keyboard to the page's view of now, never from what took it nor to a page out of sight", () => {
		expect(says()).toEqual(
			expect.arrayContaining([
				"another renderer, the last kept: keyboard true",
				"another renderer, the last gone: keyboard true",
				"taken meanwhile: keyboard true",
				"not shown on return: hidden, keyboard true",
				"shown later: shown, keyboard true",
			]),
		)
	}, 30_000)

	it("is hidden when made while Bark is, and shown with it, made as Bark comes back too", () => {
		expect(says()).toEqual(
			expect.arrayContaining([
				"made while hidden: hidden",
				"back: shown, made as Bark comes back shown",
			]),
		)
	}, 30_000)
})
