import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
const build = await Bun.build({
	entrypoints: ["src/engine/electron/smoke.ts"],
	outdir: "dist",
	target: "node",
	format: "esm",
	external: ["electron", "electron-chrome-extensions", "electron-chrome-web-store"],
})
if (!build.success) throw new AggregateError(build.logs)
const profile = mkdtempSync(join(tmpdir(), "bark-electron-"))
try {
	writeFileSync(join(profile, "intro.json"), JSON.stringify({ played: true }))
	const run = Bun.spawn(["node_modules/.bin/electron", "dist/smoke.js"], {
		stdout: "inherit",
		stderr: "inherit",
		env: {
			...process.env,
			BARK_WINDOW: "hidden",
			BARK_PROFILE_DIR: profile,
			BARK_TELEMETRY: "0",
			BARK_EXTENSIONS: "",
			ELECTRON_RUN_AS_NODE: undefined,
			BARK_UI_URL: undefined,
		},
	})
	process.exitCode = await run.exited
} finally {
	rmSync(profile, { recursive: true, force: true })
}
