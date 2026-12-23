import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"

// The host's half of a Little Arc giving the focus back (`SourceApp.swift`), which activates nothing here. The
// shell's half is in `LittleArcFocus.play.test.ts`.
it.runIf(process.platform === "darwin")(
	"names the app a link came from, and gives nothing back to one that quit or that the person left",
	() => {
		const dir = mkdtempSync(join(tmpdir(), "bark-source-app-"))
		try {
			const mac = join(import.meta.dirname, "../../native/macos")
			const check = join(dir, "check")
			execFileSync("swiftc", [
				"-parse-as-library",
				...["Headless", "SourceApp", "tests/SourceAppCheck"].map((file) =>
					join(mac, file + ".swift"),
				),
				"-o",
				check,
			])
			const said = execFileSync(check, [], {
				encoding: "utf8",
				env: { ...process.env, BARK_HEADLESS: "1" },
			})
			expect(said.trim()).toBe("ok")
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	},
	60_000,
)
