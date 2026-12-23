import { execFileSync } from "node:child_process"
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

const ROOT = join(import.meta.dirname, "..")
const BROWSER_PASSKEYS = "com.apple.developer.web-browser.public-key-credential"

// The tools that read and write property lists are macOS's own. Each test starts several, slow on a busy Mac.
describe.runIf(process.platform === "darwin")(
	"what Bark.app claims from its provisioning profile",
	{ timeout: 30_000 },
	() => {
		let dir = ""
		beforeEach(() => {
			dir = mkdtempSync(join(tmpdir(), "bark-entitlements-"))
		})
		afterEach(() => rmSync(dir, { recursive: true, force: true }))

		/** Bark.app's entitlements, as `plutil` prints them, for the profile at `profile`. */
		const claims = (profile: string) => {
			const entitlements = join(dir, "Bark.entitlements")
			copyFileSync(join(ROOT, "apps/shell/macos/Bark.entitlements"), entitlements)
			execFileSync(join(ROOT, "scripts/profile-entitlements.sh"), [profile, entitlements])
			return execFileSync("plutil", ["-p", entitlements], { encoding: "utf8" })
		}

		const profileGranting = (capability: string) => {
			const profile = join(dir, "profile.plist")
			writeFileSync(
				profile,
				`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>TeamIdentifier</key><array><string>TEAM123456</string></array>
<key>Entitlements</key><dict>
<key>com.apple.application-identifier</key><string>TEAM123456.dev.bark.browser</string>
${capability}</dict>
</dict></plist>`,
			)
			return profile
		}

		it("claims the browser passkey capability when the profile grants it", () => {
			const claimed = claims(profileGranting(`<key>${BROWSER_PASSKEYS}</key><true/>`))
			expect(claimed).toContain(`"${BROWSER_PASSKEYS}" => true`)
			expect(claimed).toContain('"TEAM123456.dev.bark.browser.webauthn"')
		})

		it.each([
			["lacks it", ""],
			["denies it", `<key>${BROWSER_PASSKEYS}</key><false/>`],
		])("leaves the capability out when the profile %s, and keeps the rest", (_, capability) => {
			const claimed = claims(profileGranting(capability))
			expect(claimed).not.toContain(BROWSER_PASSKEYS)
			expect(claimed).toContain('"com.apple.application-identifier" => "TEAM123456.dev.bark.browser"')
			expect(claimed).toContain('"com.apple.developer.team-identifier" => "TEAM123456"')
			expect(claimed).toContain('"TEAM123456.dev.bark.browser.webauthn"')
			expect(claimed).toContain('"com.apple.security.device.camera" => true')
		})

		it("claims the capability for the checked-in profile only if that profile grants it", () => {
			const profile = join(dir, "checked-in.plist")
			execFileSync("security", [
				"cms",
				"-D",
				"-i",
				join(ROOT, "apps/shell/macos/Bark.provisionprofile"),
				"-o",
				profile,
			])
			const granted = execFileSync("plutil", ["-p", profile], { encoding: "utf8" })
			const claim = `"${BROWSER_PASSKEYS}" => true`
			expect(claims(profile).includes(claim)).toBe(granted.includes(claim))
		})
	},
)
