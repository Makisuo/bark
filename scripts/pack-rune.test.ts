import { spawnSync } from "node:child_process"
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"

const ROOT = join(import.meta.dirname, "..")
const FRAMEWORK = "Chromium Embedded Framework.framework"
const PLIST = (version: string) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>
`

/** The pack script's build section, as it is: what comes before needs a signing identity, what follows an app. */
const buildSection = () => {
	// Run below, not asserted on.
	// oxlint-disable-next-line test-slop/no-source-text-assertions
	const script = readFileSync(join(ROOT, "scripts/pack-rune.sh"), "utf8")
	const start = script.indexOf('step "Building $VERSION')
	const end = script.indexOf("SECURITY_KEY=", start)
	if (start < 0 || end < 0)
		throw new Error("scripts/pack-rune.sh has no build section where this test looks")
	return script.slice(start, end)
}

const directories: Array<string> = []
afterEach(() => {
	for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/**
 * Runs the build section in a checkout whose engine is newer than the crate's, with a shell build that links
 * the engine as `apps/shell/scripts/rune.ts` does.
 */
const pack = (env: Record<string, string> = {}) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "bark-pack-rune-")))
	directories.push(root)
	const write = (path: string, content: string, executable = false) => {
		mkdirSync(join(root, path, ".."), { recursive: true })
		writeFileSync(join(root, path), content)
		if (executable) chmodSync(join(root, path), 0o755)
	}
	write(
		"chromium/cef-build.json",
		JSON.stringify({
			cef: "160.1.0",
			tag: "cef-160.1.0-bark.1",
			crate: { cef: "158.0.7" },
			arm64: { sha256: "a".repeat(64) },
		}),
	)
	const engine = `apps/shell/dist/cef-builds/${"a".repeat(64)}/${FRAMEWORK}`
	write(`${engine}/Resources/Info.plist`, PLIST("160.1.0.0"))
	mkdirSync(join(root, "scripts"))
	copyFileSync(join(ROOT, "scripts/fetch-cef.sh"), join(root, "scripts/fetch-cef.sh"))
	chmodSync(join(root, "scripts/fetch-cef.sh"), 0o755)
	write(
		"bin/bun",
		`#!/bin/sh
[ "$1" = run ] || PATH=$REAL_PATH exec bun "$@"
echo "\${BARK_CEF_FRAMEWORK:-none}" > "$TEST_ROOT/local-engine"
mkdir -p dist/rune/Frameworks
ln -s "$TEST_ROOT/${engine}" "dist/rune/Frameworks/${FRAMEWORK}"
`,
		true,
	)
	for (const tool of ["cargo", "lipo"]) write(`bin/${tool}`, "#!/bin/sh\n", true)
	mkdirSync(join(root, "apps/shell"), { recursive: true })
	const path = process.env["PATH"] ?? ""
	const result = spawnSync(
		"/bin/zsh",
		[
			"-fc",
			`set -euo pipefail
step() { : }
VERSION=1.0.0 ARCH=arm64 MACHO_ARCH=arm64 TRIPLE=aarch64-apple-darwin
${buildSection()}
print -r -- "packs $CEF_FRAMEWORK"`,
		],
		{
			cwd: root,
			encoding: "utf8",
			env: {
				HOME: root,
				PATH: `${join(root, "bin")}:${path}`,
				REAL_PATH: path,
				TEST_ROOT: root,
				...env,
			},
		},
	)
	return {
		result,
		engine: join(root, engine),
		localEngine: () => readFileSync(join(root, "local-engine"), "utf8").trim(),
	}
}

describe.skipIf(process.platform !== "darwin")("scripts/pack-rune.sh", () => {
	it("packs the engine the build linked when Bark's is newer than the crate's", () => {
		const { result, engine } = pack()
		expect(result.stderr).toBe("")
		expect(result.stdout.trim()).toBe(`packs ${engine}`)
		expect(result.status).toBe(0)
	})

	it("never builds with a local engine someone is trying", () => {
		const { result, localEngine } = pack({ BARK_CEF_FRAMEWORK: "/tmp/a local build.framework" })
		expect(result.status).toBe(0)
		expect(localEngine()).toBe("none")
	})
})
