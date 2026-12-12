/**
 * Packs Bark for Windows or Linux, as `scripts/pack-mac.sh` does for macOS:
 *
 *   bun apps/shell/scripts/package.ts <win|linux> [x64|arm64]
 *
 * Builds the UI, the shell and the `bark` command line tool, stages them as the app, and hands that to
 * electron-builder, which writes to `release/`: an NSIS installer and a zip for Windows, an AppImage, a
 * .deb and a tarball for Linux, and beside them the update feed electron-updater reads (`latest.yml`,
 * `latest-linux.yml`, `latest-linux-arm64.yml`), which the release publishes with them. The installed
 * Windows app, the AppImage and the .deb update themselves from it (`src/updater.ts`); the zip and the
 * tarball do not. Run it on the platform it packs for (CI does, in `desktop-builds.yaml`): electron-builder
 * cannot set a Windows app's icon or version without Windows.
 *
 * The app is packed into `app.asar` with Electron's fuses flipped as on the Mac (`fuses.ts`). The .deb
 * carries electron-builder's AppArmor profile (`/etc/apparmor.d/bark`, unconfined but allowed user
 * namespaces), which its install script loads, so Chromium's sandbox starts on Ubuntu 24.04 and later.
 *
 * Windows builds are signed with Azure Trusted Signing when its settings are in the environment (as the
 * Release workflow passes them; `AZURE_SIGNING` below, and `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and
 * `AZURE_CLIENT_SECRET`, which Azure's own tools read), and then name their publisher in the update feed's
 * `app-update.yml`, so electron-updater installs only an update signed by the same publisher. Without
 * them the build is unsigned, says so loudly, and still packs.
 */
import { cp, mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { FUSES } from "./fuses.ts"

const PLATFORMS = { win: "windows", linux: "linux" } as const
type Platform = keyof typeof PLATFORMS

const isPlatform = (value: string | undefined): value is Platform => value === "win" || value === "linux"

function fail(message: string): never {
	console.error(message)
	process.exit(1)
}

const [platform, arch = process.arch] = process.argv.slice(2)
if (!isPlatform(platform)) fail("usage: package.ts <win|linux> [x64|arm64]")
if (arch !== "x64" && arch !== "arm64") fail(`cannot pack for ${arch}: use x64 or arm64`)

const ROOT = resolve(import.meta.dirname, "../../..")
const RELEASES_REPO = process.env.BARK_RELEASES_REPO ?? "Makisuo/bark-releases"
const SHELL = join(ROOT, "apps/shell")

/** Azure Trusted Signing's settings, from the environment variable named for each. */
const AZURE_SIGNING = {
	publisherName: "AZURE_SIGNING_PUBLISHER_NAME",
	endpoint: "AZURE_SIGNING_ENDPOINT",
	codeSigningAccountName: "AZURE_SIGNING_ACCOUNT",
	certificateProfileName: "AZURE_SIGNING_CERTIFICATE_PROFILE",
} as const
const AZURE_CREDENTIALS = ["AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET"] as const

/** How to sign a Windows build, or `undefined`, having said why not, when the environment cannot. */
const azureSignOptions = () => {
	const missing = [...Object.values(AZURE_SIGNING), ...AZURE_CREDENTIALS].filter(
		(name) => (process.env[name] ?? "") === "",
	)
	if (missing.length > 0) {
		const message = `This Windows build is NOT SIGNED: ${missing.join(", ")} not set. SmartScreen will warn whoever runs it, and its updates are not checked for a signature.`
		// An annotation on the workflow run, where a line of the log would go unseen.
		console.warn(process.env.GITHUB_ACTIONS === "true" ? `::warning title=Unsigned::${message}` : message)
		return undefined
	}
	return Object.fromEntries(
		Object.entries(AZURE_SIGNING).map(([option, name]) => [option, process.env[name] ?? ""]),
	)
}

const run = (cmd: Array<string>, cwd = ROOT) => {
	console.log(`$ ${cmd.join(" ")}`)
	const result = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" })
	if (result.exitCode !== 0) fail(`${cmd[0]} failed with ${result.exitCode}`)
}

const shell: {
	version: string
	dependencies: Record<string, string>
} = await Bun.file(join(SHELL, "package.json")).json()
const version = shell.version
// castlabs' Electron, installed from its git tag: its version (`45.5.0+wvcus`) names its release.
const electron: { version: string } = await Bun.file(Bun.resolveSync("electron/package.json", SHELL)).json()
const electronVersion = electron.version

// --- Build ---------------------------------------------------------------------------------------
run(["bunx", "vite", "build"], join(ROOT, "apps/ui"))
run(["bun", "run", "build"], SHELL)

// Real, since electron-builder refuses files reached through a symlink (macOS's /var is one).
const work = await realpath(await mkdtemp(join(tmpdir(), "bark-package-")))
try {
	const cli = join(work, "cli", platform === "win" ? "bark.exe" : "bark")
	run([
		"bun",
		"build",
		"apps/cli/src/main.ts",
		"--compile",
		`--target=bun-${PLATFORMS[platform]}-${arch}`,
		"--outfile",
		cli,
	])

	// --- Stage the app: the shell's bundles and its two runtime libraries, as pack-mac.sh does -----
	const app = join(work, "app")
	await mkdir(join(app, "dist"), { recursive: true })
	// Every preload the build makes (`*.cjs`): the shell loads each by name, and a missing one fails quietly.
	// Include the browser bundles for styled shots and sandboxed sidebar widgets.
	// The haptics helper and the Picture in Picture addon are macOS's and are not built here.
	const bundles = new Bun.Glob("{main.js,shot-stage.js,widget-runtime.js,*.cjs}")
	for await (const file of bundles.scan(join(SHELL, "dist")))
		await cp(join(SHELL, "dist", file), join(app, "dist", file))
	const keep = ["electron-chrome-extensions", "electron-chrome-web-store"]
	await Bun.write(
		join(app, "package.json"),
		JSON.stringify(
			{
				name: "bark",
				productName: "Bark",
				version,
				description: "A Chromium browser in the spirit of Arc",
				author: { name: "Bark" },
				// The .deb needs one: the public releases, where these builds are downloaded from.
				homepage: `https://github.com/${RELEASES_REPO}`,
				type: "module",
				main: "dist/main.js",
				dependencies: Object.fromEntries(keep.map((name) => [name, shell.dependencies[name]])),
			},
			null,
			2,
		),
	)
	run(["npm", "install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--silent"], app)

	// VMP-sign the Windows build with castlabs EVS right after electron-builder flips fuses and before
	// Authenticode signing and installer packing, so Widevine DRM plays on Windows too.
	let afterPack: string | undefined
	if (platform === "win") {
		const evsUser = process.env.EVS_ACCOUNT_NAME ?? ""
		const evsPass = process.env.EVS_PASSWD ?? ""
		if (evsUser !== "" && evsPass !== "") {
			afterPack = join(work, "after-pack.cjs")
			await Bun.write(
				afterPack,
				[
					'const { execFileSync } = require("node:child_process")',
					"exports.default = async ({ appOutDir }) => {",
					'\tconst evs = (args) => execFileSync("uvx", ["--from", "castlabs-evs==1.3.3", ...args], { stdio: "inherit" })',
					'\tevs(["evs-account", "reauth", "--account-name", process.env.EVS_ACCOUNT_NAME, "--passwd", process.env.EVS_PASSWD])',
					'\tevs(["evs-vmp", "sign-pkg", appOutDir])',
					'\tevs(["evs-vmp", "verify-pkg", appOutDir])',
					"}",
					"",
				].join("\n"),
			)
		} else {
			const message =
				"This Windows build is NOT VMP-signed (EVS_ACCOUNT_NAME / EVS_PASSWD not set): protected video (Widevine DRM) will not play."
			console.warn(
				process.env.GITHUB_ACTIONS === "true" ? `::warning title=Unsigned VMP::${message}` : message,
			)
		}
	}

	// --- Package -----------------------------------------------------------------------------------
	const config = {
		appId: "dev.bark.browser",
		productName: "Bark",
		electronVersion,
		// castlabs' releases, which carry Widevine; electron-builder appends the version to this.
		electronDownload: { mirror: "https://github.com/castlabs/electron-releases/releases/download/v" },
		directories: { app, output: join(ROOT, "release") },
		npmRebuild: false,
		asar: true,
		electronFuses: FUSES,
		afterPack,
		// The UI is read from `resources/ui/dist` (`ElectronEngine.ts`), the command from `resources/bark`.
		extraResources: [
			{ from: join(ROOT, "apps/ui/dist"), to: "ui/dist" },
			{ from: cli, to: platform === "win" ? "bark.exe" : "bark" },
		],
		icon: join(ROOT, "assets/brand/app-icon.png"),
		protocols: [{ name: "Web site URL", schemes: ["http", "https"] }],
		// The arch written out, as electron-builder names x64 `x86_64` in an AppImage and `amd64` in a .deb:
		// the landing page links to each file by this name (`apps/web/src/downloads.ts`).
		artifactName: `Bark-\${version}-\${os}-${arch}.\${ext}`,
		// Where the feed is read from, the latest release (`src/updates.ts`). Nothing is uploaded from here
		// (`--publish never`): this makes electron-builder write the `latest*.yml` the updater reads, and the
		// `package-type` that tells a .deb's Bark how it was installed.
		publish: { provider: "generic", url: `https://github.com/${RELEASES_REPO}/releases/latest/download` },
		// With `azureSignOptions`, electron-builder signs the app, the installer and the uninstaller, and
		// writes `publisherName` to `app-update.yml`, which electron-updater checks each update against.
		win: {
			target: ["nsis", "zip"],
			azureSignOptions: platform === "win" ? azureSignOptions() : undefined,
		},
		nsis: {
			oneClick: false,
			allowToChangeInstallationDirectory: true,
			// Registers Bark as a web browser, so Settings ▸ Default apps can make it the default.
			include: join(SHELL, "scripts/installer.nsh"),
		},
		linux: {
			target: ["AppImage", "deb", "tar.gz"],
			category: "Network",
			maintainer: "Bark <bark@barkbrowser.com>",
			mimeTypes: ["text/html", "x-scheme-handler/http", "x-scheme-handler/https"],
		},
	}
	const configFile = join(work, "electron-builder.json")
	await Bun.write(configFile, JSON.stringify(config, null, 2))
	run([
		"bunx",
		"electron-builder@26.0.12",
		`--${platform}`,
		`--${arch}`,
		"--config",
		configFile,
		"--publish",
		"never",
	])
	console.log(`Packed Bark ${version} for ${platform} ${arch} into release/`)
} finally {
	await rm(work, { recursive: true, force: true })
}
