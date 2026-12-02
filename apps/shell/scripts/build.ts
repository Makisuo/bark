/**
 * Bundles the main process (ESM) and the UI's preload (CommonJS, since it runs sandboxed) into `dist/`.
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
])

for (const build of builds) {
	if (!build.success) {
		for (const log of build.logs) console.error(log)
		process.exit(1)
	}
}

export {}
