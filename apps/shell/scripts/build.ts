/**
 * Bundles the main process (ESM) and the four preloads (CommonJS, since they run sandboxed: the UI's, the
 * page agents' code runs in, the tabs', for their media, and the extensions') into `dist/`.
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
 */
if (process.platform === "darwin") {
	const swift = Bun.spawnSync(["swiftc", "-O", "native/haptics.swift", "-o", "dist/haptics"], {
		stderr: "inherit",
	})
	if (swift.exitCode !== 0) console.warn("Could not build the haptics helper: the trackpad will stay still")

	// The Picture in Picture addon (`native/floating-pip.mm`, loaded by `src/engine/electron/floating-pip.ts`).
	// It needs no Node headers: Electron provides the Node-API symbols when it loads it.
	const pip = Bun.spawnSync(
		[
			"clang++",
			"-fobjc-arc",
			"-O2",
			"-bundle",
			"-undefined",
			"dynamic_lookup",
			"-framework",
			"AppKit",
			"native/floating-pip.mm",
			"-o",
			"dist/floating-pip.node",
		],
		{ stderr: "inherit" },
	)
	if (pip.exitCode !== 0)
		console.warn("Could not build the Picture in Picture addon: it will stay off full-screen apps")
}

export {}
