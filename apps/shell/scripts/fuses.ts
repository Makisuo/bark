/**
 * Electron's fuses, as every release of Bark sets them: switches in the Electron binary itself, flipped
 * before it is signed, so a signed Bark cannot be made to run something other than Bark.
 *
 *   bun apps/shell/scripts/fuses.ts <Bark.app>
 *     flips them in a packed Mac app (`scripts/pack-mac.sh`), then reads them back and fails unless each
 *     is as set. `scripts/package.ts` hands the same list to electron-builder for Windows and Linux.
 *   bun apps/shell/scripts/fuses.ts --check <Bark.app | Bark.exe | bark>
 *     only reads them, and fails unless each is as set (`desktop-builds.yaml`, after electron-builder).
 *
 * Without them the signed app could be started as plain Node (`ELECTRON_RUN_AS_NODE`), told to load code
 * with `NODE_OPTIONS` or opened to a debugger with `--inspect`, and whatever ran so would have Bark's
 * camera, microphone and screen grants and its keychain items. The app's code must be the `app.asar`
 * whose header hash the signed Info.plist (or, on Windows, the signed .exe) carries, and nothing else.
 *
 * Cookies are encrypted on disk with a key in the keychain (or the platform's secret store), as Chrome
 * does. Chromium still reads the plaintext cookies an earlier Bark wrote and encrypts each as it next
 * writes it, so nobody is signed out; but the change is one way, and turning it off again would leave
 * every encrypted cookie unreadable.
 */
import { FuseV1Options, FuseVersion, flipFuses, getCurrentFuseWire } from "@electron/fuses"

/** The fuses, by electron-builder's names for them (its `electronFuses`). */
export const FUSES = {
	runAsNode: false,
	enableNodeOptionsEnvironmentVariable: false,
	enableNodeCliInspectArguments: false,
	enableEmbeddedAsarIntegrityValidation: true,
	onlyLoadAppFromAsar: true,
	enableCookieEncryption: true,
} as const

/** The same, by `@electron/fuses`' names. */
const BY_OPTION = {
	[FuseV1Options.RunAsNode]: FUSES.runAsNode,
	[FuseV1Options.EnableNodeOptionsEnvironmentVariable]: FUSES.enableNodeOptionsEnvironmentVariable,
	[FuseV1Options.EnableNodeCliInspectArguments]: FUSES.enableNodeCliInspectArguments,
	[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: FUSES.enableEmbeddedAsarIntegrityValidation,
	[FuseV1Options.OnlyLoadAppFromAsar]: FUSES.onlyLoadAppFromAsar,
	[FuseV1Options.EnableCookieEncryption]: FUSES.enableCookieEncryption,
} as const

/** How the wire reads back: the characters `0` and `1` (`FuseState`, which the package does not export). */
const DISABLED = 48
const ENABLED = 49

if (import.meta.main) {
	const [first, second] = process.argv.slice(2)
	const check = first === "--check"
	const app = check ? second : first
	if (app === undefined) {
		console.error("usage: fuses.ts [--check] <Bark.app | Bark.exe | bark>")
		process.exit(1)
	}
	if (!check)
		await flipFuses(app, {
			version: FuseVersion.V1,
			// Flipping a fuse breaks the binary's signature. pack-mac.sh signs it again right after, but an
			// arm64 Mac runs nothing unsigned, so an ad-hoc signature keeps the app runnable in between.
			resetAdHocDarwinSignature: true,
			...BY_OPTION,
		})
	const wire = await getCurrentFuseWire(app)
	const wrong = Object.entries(BY_OPTION)
		.filter(([option, on]) => wire[Number(option) as FuseV1Options] !== (on ? ENABLED : DISABLED))
		.map(([option]) => FuseV1Options[Number(option)])
	if (wrong.length > 0) {
		console.error(`These fuses are not as Bark sets them: ${wrong.join(", ")}`)
		process.exit(1)
	}
	console.log(`Electron's fuses are set in ${app}`)
}

export {}
