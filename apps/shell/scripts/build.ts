/**
 * Bundles the main process (ESM) and the four preloads (CommonJS, since they run sandboxed: the UI's, the
 * page agents' code runs in, the tabs', for their media, and the extensions') into `dist/`, and with them
 * the script a styled shot's page draws its 3D with (`src/control/shot/stage`).
 * The extension libraries stay external: they find their own preload scripts in `node_modules`.
 */
const external: Array<string> = ["electron", "electron-chrome-extensions", "electron-chrome-web-store"]

const builds = await Promise.all([
	Bun.build({
		entrypoints: ["src/main.ts"],
		outdir: "dist",
		target: "node",
		format: "esm",
		external,
		naming: "main.js",
		sourcemap: "linked",
	}),
	Bun.build({
		entrypoints: ["src/preload.ts"],
		outdir: "dist",
		target: "node",
		format: "cjs",
		// The preload runs sandboxed, where only `electron` resolves: bundle everything else.
		external: ["electron"],
		naming: "preload.cjs",
	}),
	Bun.build({
		entrypoints: ["src/code-preload.ts"],
		outdir: "dist",
		target: "node",
		format: "cjs",
		// The code runner's page is sandboxed too.
		external: ["electron"],
		naming: "code-preload.cjs",
	}),
	Bun.build({
		entrypoints: ["src/media-preload.ts"],
		outdir: "dist",
		target: "node",
		format: "cjs",
		// Every tab's page runs it, sandboxed.
		external: ["electron"],
		naming: "media-preload.cjs",
	}),
	Bun.build({
		entrypoints: ["src/extension-preload.ts"],
		outdir: "dist",
		target: "node",
		format: "cjs",
		// Extensions' pages and service workers run it, sandboxed.
		external: ["electron"],
		naming: "extension-preload.cjs",
	}),
	Bun.build({
		entrypoints: ["src/control/shot/stage/main.ts"],
		outdir: "dist",
		// The shell reads it and runs it in a shot's page, which loads no script of its own.
		target: "browser",
		format: "iife",
		minify: true,
		naming: "shot-stage.js",
	}),
])

for (const build of builds) {
	if (!build.success) {
		for (const log of build.logs) console.error(log)
		process.exit(1)
	}
}

/**
 * The haptics helper (`native/haptics.swift`, run by `src/haptics.ts`), next to `main.js`. Without Swift's
 * compiler the browser builds anyway, and only the trackpad stays still.
 *
 * It and the Picture in Picture addon are built for both Apple Silicon and Intel, as one universal file
 * each, so the arm64 and the x64 app (`scripts/pack-mac.sh`) take the same `dist/`, and for the oldest
 * macOS Electron runs on, rather than for the Mac that builds them.
 */
if (process.platform === "darwin") {
	const MACOS = "13.0"
	const ARCHS = ["arm64", "x86_64"] as const
	const ok = (cmd: Array<string>) => Bun.spawnSync(cmd, { stderr: "inherit" }).exitCode === 0

	const slices = ARCHS.map((arch) => ({ arch, out: `dist/haptics-${arch}` }))
	const swift =
		slices.every(({ arch, out }) =>
			ok(["swiftc", "-O", "-target", `${arch}-apple-macos${MACOS}`, "native/haptics.swift", "-o", out]),
		) && ok(["lipo", "-create", ...slices.map(({ out }) => out), "-output", "dist/haptics"])
	for (const { out } of slices) Bun.spawnSync(["rm", "-f", out])
	if (!swift) {
		Bun.spawnSync(["rm", "-f", "dist/haptics"])
		console.warn("Could not build the haptics helper: the trackpad will stay still")
	}

	// The Picture in Picture addon (`native/floating-pip.mm`, loaded by `src/engine/electron/floating-pip.ts`).
	// It needs no Node headers: Electron provides the Node-API symbols when it loads it.
	const pip = ok([
		"clang++",
		"-fobjc-arc",
		"-O2",
		"-bundle",
		"-undefined",
		"dynamic_lookup",
		...ARCHS.flatMap((arch) => ["-arch", arch]),
		`-mmacosx-version-min=${MACOS}`,
		"-framework",
		"AppKit",
		"native/floating-pip.mm",
		"-o",
		"dist/floating-pip.node",
	])
	if (!pip) {
		Bun.spawnSync(["rm", "-f", "dist/floating-pip.node"])
		console.warn("Could not build the Picture in Picture addon: it will stay off full-screen apps")
	}
}

export {}
