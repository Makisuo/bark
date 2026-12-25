import { tablerLicense } from "@bark/mod-ui/icons"
import {
	copyFileSync,
	lstatSync,
	mkdirSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
} from "node:fs"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { renderDockIcons } from "./dock-icons.ts"
import { announce, launchMode } from "./headless.ts"
import { takeBuildLock, tryBuildLock } from "./build-lock.ts"
import { otherWorktrees, recordToolchain, seedBuild, toolchain } from "./seed-build.ts"
import { fuzzEnvironment } from "../src/engine/trial/fuzz-options.ts"
import { smokeEnvironment } from "../src/engine/trial/smoke-options.ts"
import shell from "../package.json" with { type: "json" }

const mac = process.platform === "darwin"
const windows = process.platform === "win32"
if (!mac && process.platform !== "linux" && !windows) throw new Error("Unsupported Rune platform")
if (!mac && process.env.BARK_CHROMIUM === "0") throw new Error("This platform requires Chromium")
// The shell is compiled ahead of time, which Bun does from 1.5 (a canary build until it is released).
if (!Bun.semver.satisfies(Bun.version, ">=1.5.0"))
	throw new Error(
		`Bark's shell compiles with Bun 1.5 or later (bun upgrade --canary); this is ${Bun.version}`,
	)
/**
 * Headless or visible (`headless.ts`): a smoke run and a run from no terminal, an agent's, show nothing.
 * The native process reads `BARK_HEADLESS` (`native/macos/Headless.swift`), and so do the shell and the
 * smoke run they start. Only macOS has a headless host.
 */
const mode = mac
	? launchMode(process.argv.slice(2), process.env, process.stdin.isTTY === true)
	: { headless: false, reason: "not macOS", args: process.argv.slice(2) }
process.env.BARK_HEADLESS = mode.headless ? "1" : "0"
// `--only` and `--times`: some of the smoke run's checks (`smoke-options.ts`), a wrong name said before the build.
Object.assign(process.env, smokeEnvironment(process.argv))
const buildOnly = process.argv.includes("--build-only")
if (mac && !buildOnly) console.log(announce(mode))
mkdirSync("dist/rune", { recursive: true })

/**
 * One build at a time in a checkout: runs started together (agents' smoke runs, say) each build into
 * `dist/rune`, and one's build must not take apart what another's is writing. The lock is the operating
 * system's on `dist/rune/.build-lock` (`build-lock.ts`), held by this process until it gives it back or
 * ends. It is given back before Bark runs, so runs overlap, and what a build replaces under a run is
 * renamed into place (`put`), which leaves the run the file it opened.
 */
const lock = takeBuildLock("dist/rune/.build-lock", () =>
	console.log("Waiting for another build of Bark in this checkout"),
)
const unlock = lock.release
/** Writes `file` whole, renamed into place, so nothing reads it half written or loses the one it opened. */
const put = async (file: string, data: Blob | string) => {
	const temporary = join(dirname(file), `.${process.pid}.${basename(file)}`)
	await Bun.write(temporary, data)
	renameSync(temporary, file)
}
/** The script a build made of its one entry point. */
const entryOf = (built: Bun.BuildOutput) => {
	const [output] = built.outputs.filter((each) => each.kind === "entry-point")
	if (output === undefined) throw new Error("The build made no script")
	return output
}
/**
 * Cargo's target folder. On Windows it is a short one outside the checkout, one per checkout: MSVC opens no
 * path of 260 characters or more, and cef-dll-sys builds CEF's C++ wrapper with CMake deep inside it, past
 * that limit from a worktree. `dist/rune/release` is a junction to its release folder, so the host, CEF's
 * files beside it and the scripts that read them are where every platform has them. `CARGO_TARGET_DIR`
 * names another.
 */
const target = windows
	? process.env.CARGO_TARGET_DIR ||
		join(
			process.env.LOCALAPPDATA ?? tmpdir(),
			"Bark",
			"build",
			createHash("sha256").update(resolve(".")).digest("hex").slice(0, 12),
		)
	: "dist/rune"
if (windows) {
	const release = join(target, "release")
	mkdirSync(release, { recursive: true })
	const linked = lstatSync("dist/rune/release", { throwIfNoEntry: false })?.isSymbolicLink()
	if (!linked || realpathSync("dist/rune/release") !== realpathSync(release)) {
		rmSync("dist/rune/release", { recursive: true, force: true })
		symlinkSync(resolve(release), "dist/rune/release", "junction")
	}
}
/**
 * The oldest macOS Bark runs on, which the app's `LSMinimumSystemVersion` says too (`scripts/pack-rune.sh`).
 * Rust and the Swift build in `native/rune/build.rs` read it from the environment.
 */
const MINIMUM_MACOS = "13.0"
if (mac) process.env.MACOSX_DEPLOYMENT_TARGET ??= MINIMUM_MACOS
if (mac) {
	const root = resolve("../..")
	const current = toolchain(process.env)
	recordToolchain(root, current)
	// A checkout with no build yet starts from another worktree's (`seed-build.ts`). A build that ships, or a
	// runner's, compiles everything itself.
	if (!process.argv.includes("--ship") && !process.env.CI && process.env.BARK_SEED_BUILD !== "0")
		for (const { path, from } of seedBuild(root, otherWorktrees(root), current, tryBuildLock))
			console.log(`Cloned ${path} from ${from}`)
}
// Bark for Mac is for Apple Silicon only, and is built on it.
if (mac && process.arch !== "arm64") throw new Error("Bark for Mac builds on Apple Silicon only")
const time = (file: string) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0
// The environment is passed as it is now: Bun gives a child the one it started with otherwise, without
// what this script set since (`BARK_HEADLESS`, the fuzz mode's options from `fuzzEnvironment`).
const run = (cmd: string[]) => {
	const result = Bun.spawnSync(cmd, {
		stdout: "inherit",
		stderr: "inherit",
		stdin: "inherit",
		env: process.env,
	})
	if (!result.success) process.exit(result.exitCode || 1)
}

// Rune has no DOM: keep stylesheets and Effect UI's DOM host out of its bundles.
const nativeOnly: Bun.BunPlugin = {
	name: "native-ui-only",
	setup(build) {
		build.onLoad({ filter: /\.css$|[\\/]BrowserHost\./ }, ({ path }) => {
			throw new Error("Browser dependency in Rune: " + path)
		})
	},
}
if (!mac) {
	const helper = process.platform === "win32" ? "desktop.ps1" : "desktop.py"
	await Bun.write(join("dist/rune", helper), Bun.file(join("native/desktop", helper)))
}
await put("dist/rune/welcome.mp3", Bun.file("../ui/public/welcome.mp3"))
await put("dist/rune/intro.mp3", Bun.file("../ui/public/intro.mp3"))
for (const n of [1, 2, 3]) {
	const file = "intro-specks-" + n + ".png"
	await put("dist/rune/" + file, Bun.file("../ui/src/grain/" + file))
}
/** Builds a Swift helper, once its source changes. */
const swiftHelper = (source: string, out: string, flags: ReadonlyArray<string> = []) => {
	if (time(source) <= time(out)) return
	run(["swiftc", ...flags, "-target", `arm64-apple-macos${MINIMUM_MACOS}`, source, "-o", out])
}
if (mac) swiftHelper("../ui/native/rune/Widget.swift", "dist/rune/widget", ["-O"])
else {
	run([
		"cargo",
		"build",
		"--locked",
		"--release",
		"--manifest-path",
		"native/widget/Cargo.toml",
		"--target-dir",
		target,
	])
	const widget = process.platform === "win32" ? "widget.exe" : "widget"
	copyFileSync(join("dist/rune/release", widget), join("dist/rune", widget))
}
// Both bare JS engines get the same timer, text and console globals.
const prelude = await Bun.file("../ui/native/rune/widget-prelude.js").text()
const widgetPlatform = mac ? "MacIntel" : process.platform === "win32" ? "Win32" : "Linux"

const runtime = await Bun.build({
	plugins: [nativeOnly],
	entrypoints: ["../../packages/mod-ui/src/rune.ts"],
	banner: prelude.replace("__platform", JSON.stringify(widgetPlatform)) + ";",
	target: "browser",
	format: "iife",
	minify: true,
	define: { "process.env.NODE_ENV": '"production"' },
})
if (!runtime.success) throw new AggregateError(runtime.logs)
await put("dist/rune/widget.js", entryOf(runtime))
// The script a styled shot's page draws its thing in space with (`control/shot/stage`), beside `main.js`:
// the shell reads it and runs it in the page, which loads no script of its own.
const stage = await Bun.build({
	entrypoints: ["src/control/shot/stage/main.ts"],
	target: "browser",
	format: "iife",
	minify: true,
})
if (!stage.success) throw new AggregateError(stage.logs)
await put("dist/rune/shot-stage.js", entryOf(stage))

// The Dock's pictures of the app icons, beside the bundle that shows them (`dockIconsIn` in `browser.ts`).
if (mac && !renderDockIcons("dist/rune"))
	console.warn("Could not render the app icons (they need Xcode 26): the Dock keeps Rune's own")
if (mac) swiftHelper("native/haptics.swift", "dist/rune/haptics")
// Bark builds Chromium's pages as well as WebKit's (`native/chromium`): Cargo downloads the Chromium Embedded
// Framework into `dist/rune/cef` (`CEF_PATH` in `.cargo/config.toml`), and the framework goes in `Frameworks/`
// beside the executable's folder, as in an app bundle, where the native process and the browser look for it.
// `BARK_CHROMIUM=0` builds WebKit alone, and a smoke run then checks WebKit's pages only (`trial/launcher.ts`).
/**
 * `--fuzz [--seed N] [--minutes M] [--steps K]` is a smoke run that takes random steps after the first
 * launch, in place of the scripted checks (`src/engine/trial/fuzz.ts`), with its options in the
 * environment the run inherits.
 */
const fuzz = fuzzEnvironment(process.argv)
if (fuzz) {
	Object.assign(process.env, fuzz)
	console.log("Fuzzing with seed", fuzz.BARK_FUZZ_SEED, "for", fuzz.BARK_FUZZ_MINUTES, "minutes")
}
const smoke = mac && (mode.args.includes("--smoke") || fuzz !== undefined)
const desktopSmoke = !mac && mode.args.includes("--smoke")
const chromium = process.env.BARK_CHROMIUM !== "0"
const frameworks = "dist/rune/Frameworks"
const framework = "Chromium Embedded Framework.framework"
/**
 * The framework a workspace run loads: the one Bark.app ships, so a run and the smoke run check Bark's
 * patches (`scripts/fetch-cef.sh`, which is the stock one Cargo downloaded only where there is no Bark
 * build, or with `BARK_CEF=stock`). `BARK_CEF_FRAMEWORK` names another, a local build to try before it is
 * published (`out/Bark_dev/Chromium Embedded Framework.framework` in the CEF checkout).
 */
const cefFramework = (stock: string) => {
	const local = process.env.BARK_CEF_FRAMEWORK
	if (local) {
		if (!statSync(join(local, "Resources/Info.plist"), { throwIfNoEntry: false }))
			throw new Error("BARK_CEF_FRAMEWORK is no Chromium Embedded Framework: " + local)
		console.warn("Running with the Chromium Embedded Framework at", local)
		return resolve(local)
	}
	const fetched = Bun.spawnSync(["../../scripts/fetch-cef.sh", stock], { stderr: "inherit" })
	if (!fetched.success) process.exit(fetched.exitCode || 1)
	return fetched.stdout.toString().trim()
}
/**
 * `--ship` (`bun run build`, which the app is packed from) builds the native process as Bark ships it,
 * without the offscreen tools the tests, the smoke run's input and the benchmark replay Rune with
 * (`--fixture`, `--stream`: the `offscreen` feature). Every other build has them.
 */
const ship = process.argv.includes("--ship")
const settingsPlayer = process.env.BARK_SETTINGS_PLAYER !== "0"
// A shipped build embeds no Info.plist of its own beside the bundle's (`build.rs`).
process.env.BARK_RUNE_SHIP = ship ? "1" : "0"
const features = [
	...(chromium ? ["chromium"] : []),
	...(process.platform === "win32" ? ["windows-bootstrap"] : []),
	...(ship ? [] : ["offscreen"]),
	...(settingsPlayer ? ["settings-player"] : []),
]
// cef-dll-sys builds CEF's C++ wrapper with CMake's Ninja generator. Without either, Cargo stops deep in its
// output with a CMake error that names neither.
const missingTools = chromium ? ["cmake", "ninja"].filter((tool) => Bun.which(tool) === null) : []
if (missingTools.length > 0)
	throw new Error(
		`Building Chromium's C++ wrapper needs ${missingTools.join(" and ")} on the PATH` +
			(mac ? ` (brew install ${missingTools.join(" ")})` : ""),
	)
run([
	"cargo",
	"build",
	"--release",
	"--locked",
	"--manifest-path",
	"../ui/native/rune/Cargo.toml",
	"--target-dir",
	target,
	...(process.platform === "win32" ? ["--example", "bark_windows"] : []),
	...(features.length > 0 ? ["--features", features.join(",")] : []),
	"--no-default-features",
])
if (windows) {
	const release = "dist/rune/release"
	// Copied only when Cargo wrote them anew: a file just written may still be held for a scan.
	for (const [from, to] of [
		["examples/bark_windows.dll", "bark-rune.dll"],
		["bootstrapc.exe", "bark-rune.exe"],
	] as const)
		if (time(join(release, from)) > time(join(release, to)))
			copyFileSync(join(release, from), join(release, to))
}
if (mac && !chromium) rmSync(frameworks, { recursive: true, force: true })
if (mac && chromium) {
	const [found] = [
		...new Bun.Glob(`*/cef_macos_aarch64/${framework}/Resources/Info.plist`).scanSync("dist/rune/cef"),
	]
	if (found === undefined) throw new Error("Cargo left no Chromium Embedded Framework in dist/rune/cef")
	mkdirSync(frameworks, { recursive: true })
	// Renamed over the last build's link, which a run may be loading the framework through.
	const link = join(frameworks, framework)
	const temporary = join(frameworks, `.${process.pid}.link`)
	rmSync(temporary, { force: true })
	symlinkSync(cefFramework(resolve("dist/rune/cef", dirname(dirname(found)))), temporary)
	renameSync(temporary, link)
}

/** An executable's file name on this platform. */
const executable = (name: string) => join("dist/rune", windows ? name + ".exe" : name)
/**
 * Compiles one of the shell's entries to a Bun executable ahead of time: its code, and the npm packages it
 * imports, as machine code beside Bun's runtime, which is the shell's in place of Node. The executable finds
 * what the build puts beside it in its own folder (`src/app-directory.ts`).
 */
const compile = async (entry: string, name: string, trial: boolean) => {
	// Built beside it and renamed into place: a run of the last one keeps the file it started from.
	const building = executable(`.${process.pid}.${name}`)
	const built = await Bun.build({
		plugins: [nativeOnly],
		entrypoints: [entry],
		// SAFETY: `aot` is Bun's ahead-of-time compiler (Bun 1.5, checked above), which @types/bun does not
		// describe yet; the rest is CompileBuildOptions as typed.
		compile: { outfile: building, aot: true } as Bun.CompileBuildOptions,
		// What ships leaves out Effect UI's development checks, which look through every list on every render,
		// and its hot reloading. Every other build has them.
		...(ship && { conditions: ["production"] }),
		minify: { syntax: true },
		// The icons a mod's widget names are drawn from Tabler's artwork, which the executable carries.
		banner: `/*! Tabler Icons\n${tablerLicense}*/`,
		define: {
			"process.env.BARK_SETTINGS_PLAYER": settingsPlayer ? '"1"' : '"0"',
			"process.env.BARK_TRIAL_SMOKE": trial ? '"1"' : '"0"',
			// The version an installed Bark says it is (`Desktop.version`); a run from the workspace says "dev".
			"process.env.BARK_VERSION": JSON.stringify(shell.version),
			"process.env.BARK_BETA": JSON.stringify(String(shell.beta)),
			"process.env.BARK_CHROMIUM_VERSION": JSON.stringify(
				((await Bun.file("../../chromium/cef-build.json").json()) as { chromium: string }).chromium,
			),
		},
	})
	if (!built.success) throw new AggregateError(built.logs)
	renameSync(building, executable(name))
}
if (desktopSmoke) {
	await compile("src/desktop/smoke.ts", "smoke", false)
	unlock()
	run([executable("smoke")])
} else if (smoke) {
	await compile("src/macos/smoke.ts", "smoke-main", true)
	// The launcher is the trial's, not Bark's: Bun runs it as it is, and it starts the compiled shell.
	const launcher = await Bun.build({ entrypoints: ["src/engine/trial/launcher.ts"], target: "bun" })
	if (!launcher.success) throw new AggregateError(launcher.logs)
	await put("dist/rune/smoke-launcher.js", entryOf(launcher))
	const mark = await Bun.file("../../assets/brand/mark.svg").text()
	const check = await Bun.file("src/engine/trial/check.html").text()
	await put(
		"dist/rune/check.html",
		check
			.replace('document.querySelector("footer").hidden = false', "")
			.replace("<!-- bark-mark -->", mark),
	)
	unlock()
	run([process.execPath, "dist/rune/smoke-launcher.js", ...(chromium ? ["chromium"] : []), "webkit"])
} else {
	await compile(mac ? "src/macos/main.ts" : "src/desktop/main.ts", "bark-shell", false)
	unlock()
	if (!buildOnly) run([executable("bark-shell"), ...mode.args])
}
