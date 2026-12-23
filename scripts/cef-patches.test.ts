import { spawnSync } from "node:child_process"
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
	computePatchesSha256,
	parseSeries,
	readValidatedSeries,
	verifyProvenance,
	writeProvenance,
} from "./cef-patches.ts"

const ROOT = join(import.meta.dirname, "..")
const COMMIT = "89004482e7003e635a6178275ac8c294c1512103"
/** What the mock framework answers for the one CEF API version it has, 15700. */
const MOCK_API_HASH = "a".repeat(40)

const makeTempWorkspace = () => {
	const dir = mkdtempSync(join(tmpdir(), "bark-cef-patches-"))
	const patchesDir = join(dir, "chromium/patches")
	mkdirSync(patchesDir, { recursive: true })
	const manifestPath = join(dir, "chromium/cef-build.json")
	writeFileSync(
		manifestPath,
		JSON.stringify(
			{
				cef: "158.0.7",
				chromium: "158.0.8127.108",
				cefBranch: "8127",
				cefCommit: COMMIT,
				tag: "cef-158.0.7-bark.99",
			},
			null,
			"\t",
		) + "\n",
	)
	const patch = (label: string) =>
		`Bark: ${label}.\n\nUpstream-Status: Inappropriate (test)\nOwner: bark-chromium\n\ndiff --git a/${label}.txt b/${label}.txt\n--- a/${label}.txt\n+++ b/${label}.txt\n@@ -1 +1 @@\n-old\n+new-${label}\n`
	writeFileSync(join(patchesDir, "cef-a.patch"), patch("cef-a"))
	writeFileSync(join(patchesDir, "cef-b.patch"), patch("cef-b"))
	writeFileSync(join(patchesDir, "chr-a.patch"), patch("chr-a"))
	writeFileSync(join(patchesDir, "chr-b.patch"), patch("chr-b"))
	writeFileSync(join(patchesDir, "cef-series"), "# CEF\ncef-a.patch\ncef-b.patch\n")
	writeFileSync(join(patchesDir, "series"), "# Chromium\nchr-a.patch\nchr-b.patch\n")
	return { dir, patchesDir, manifestPath }
}

describe("parseSeries and readValidatedSeries", () => {
	it("rejects internal whitespace, path separators, traversal and duplicates", () => {
		expect(() => parseSeries("bad name.patch\n", "series")).toThrow(/contains whitespace/)
		expect(() => parseSeries("a/b.patch\n", "series")).toThrow(/plain filename/)
		expect(() => parseSeries("../escape.patch\n", "series")).toThrow(/plain filename/)
		expect(() => parseSeries("a.patch\na.patch\n", "series")).toThrow(/duplicate patch entry/)
		expect(parseSeries("# comment\n  a.patch  \n\nb.patch\n", "series")).toEqual(["a.patch", "b.patch"])
	})

	it("fails when a patch is missing at the beginning, middle or end of a series", () => {
		const { dir, patchesDir } = makeTempWorkspace()
		try {
			for (const list of [
				"missing.patch\nchr-a.patch\nchr-b.patch\n",
				"chr-a.patch\nmissing.patch\nchr-b.patch\n",
				"chr-a.patch\nchr-b.patch\nmissing.patch\n",
			]) {
				writeFileSync(join(patchesDir, "series"), list)
				expect(() => readValidatedSeries(patchesDir, "series")).toThrow(
					/series names missing\.patch, which does not exist/,
				)
			}
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})
	it("fails when a patch is duplicated across cef-series and series", () => {
		const { dir, patchesDir } = makeTempWorkspace()
		try {
			writeFileSync(join(patchesDir, "series"), "cef-a.patch\nchr-a.patch\n")
			expect(() => computePatchesSha256(patchesDir)).toThrow(/duplicate patch entry/)
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})
})

describe("build provenance verification", () => {
	it("accepts a matching provenance stamp and rejects missing, stale-patch, stale-binary or wrong-commit stamps", () => {
		const { dir, patchesDir, manifestPath } = makeTempWorkspace()
		try {
			const binary = join(dir, "Chromium Embedded Framework")
			const provenance = join(dir, "bark-cef-provenance.json")
			writeFileSync(binary, "compiled-framework-v1")

			expect(() => verifyProvenance(patchesDir, manifestPath, binary, provenance)).toThrow(
				/Missing CEF build provenance/,
			)

			const written = writeProvenance(
				{ cefBranch: "8127", cefCommit: COMMIT, patchesSha256: computePatchesSha256(patchesDir) },
				binary,
				provenance,
			)
			expect(verifyProvenance(patchesDir, manifestPath, binary, provenance)).toEqual(written)

			// Editing a patch after the build must fail verification so uncompiled Bug: headers cannot be credited.
			writeFileSync(
				join(patchesDir, "chr-a.patch"),
				readFileSync(join(patchesDir, "chr-a.patch"), "utf8") + "\n",
			)
			expect(() => verifyProvenance(patchesDir, manifestPath, binary, provenance)).toThrow(
				/differs from the patches compiled into this CEF/,
			)

			// Re-stamp for edited patches, then mutate the binary -> must fail frameworkSha256 check.
			writeProvenance(
				{ cefBranch: "8127", cefCommit: COMMIT, patchesSha256: computePatchesSha256(patchesDir) },
				binary,
				provenance,
			)
			writeFileSync(binary, "compiled-framework-v2")
			expect(() => verifyProvenance(patchesDir, manifestPath, binary, provenance)).toThrow(
				/Framework binary SHA-256 .* does not match provenance/,
			)

			// Re-stamp for v2 binary, then bump cefCommit in manifest -> must fail commit check.
			writeProvenance(
				{ cefBranch: "8127", cefCommit: COMMIT, patchesSha256: computePatchesSha256(patchesDir) },
				binary,
				provenance,
			)
			const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
			manifest.cefCommit = "1".repeat(40)
			writeFileSync(manifestPath, JSON.stringify(manifest, null, "\t") + "\n")
			expect(() => verifyProvenance(patchesDir, manifestPath, binary, provenance)).toThrow(
				/Built CEF provenance is for branch 8127/,
			)
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})
})

describe.runIf(process.platform === "darwin")(
	"build-cef.sh and package-cef.sh end-to-end (macOS zsh)",
	() => {
		const initFakeCheckouts = (cefRoot: string) => {
			const src = join(cefRoot, "cef/chromium/src")
			const cef = join(src, "cef")
			mkdirSync(join(src, "chrome"), { recursive: true })
			mkdirSync(cef, { recursive: true })
			writeFileSync(join(src, "chrome/VERSION"), "MAJOR=158\nMINOR=0\nBUILD=8127\nPATCH=108\n")
			const initRepo = (repo: string, files: ReadonlyArray<string>) => {
				spawnSync("git", ["init", "-q", repo], { encoding: "utf8" })
				spawnSync("git", ["-C", repo, "config", "user.email", "test@bark.invalid"])
				spawnSync("git", ["-C", repo, "config", "user.name", "Test"])
				for (const name of files) writeFileSync(join(repo, name), "old\n")
				spawnSync("git", ["-C", repo, "add", "."])
				spawnSync("git", ["-C", repo, "commit", "-q", "-m", "init"])
			}
			initRepo(src, ["chr-a.txt", "chr-b.txt"])
			// CEF's own patches and what applies them, which here only says that it ran.
			mkdirSync(join(cef, "patch/patches"), { recursive: true })
			mkdirSync(join(cef, "tools"))
			writeFileSync(join(cef, "patch/patch.cfg"), "patches = []\n")
			writeFileSync(join(cef, "patch/patches/own.patch"), "own\n")
			writeFileSync(
				join(cef, "tools/patcher.py"),
				`import os\nsrc = ${JSON.stringify(src)}\nchromium = open(os.path.join(src, "chr-a.txt")).read()\nopen(os.path.join(src, "patched.log"), "a").write(chromium)\n`,
			)
			initRepo(cef, ["cef-a.txt", "cef-b.txt"])
			const cefCommit = spawnSync("git", ["-C", cef, "rev-parse", "HEAD"], {
				encoding: "utf8",
			}).stdout.trim()
			return { src, cef, cefCommit }
		}

		const setManifestCommit = (manifestPath: string, cefCommit: string) => {
			const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
			manifest.cefCommit = cefCommit
			writeFileSync(manifestPath, JSON.stringify(manifest, null, "\t") + "\n")
		}

		const makeMockAutomate = (dir: string, cefRoot: string) => {
			const script = join(dir, "mock-automate.sh")
			const cSrc = join(dir, "stub.c")
			writeFileSync(
				cSrc,
				"void bark_cef_run_action(void) {}\nvoid bark_cef_extensions(void) {}\nvoid bark_pip_set_player(void) {}\n" +
					`const char* cef_api_hash(int version, int entry) { return version == 15700 ? "${MOCK_API_HASH}" : 0; }\n`,
			)
			const outDir = join(cefRoot, "cef/chromium/src/out/Release_GN_arm64")
			const fw = join(outDir, "Chromium Embedded Framework.framework")
			const logFile = join(dir, "automate-args.log")
			writeFileSync(
				script,
				`#!/bin/zsh
set -euo pipefail
print -r -- "$*" >> "${logFile}"
for arg in "$@"; do
  if [[ $arg == --force-build ]]; then
    mkdir -p "${fw}/Versions/A/Resources"
    clang -dynamiclib -arch arm64 -o "${fw}/Versions/A/Chromium Embedded Framework" "${cSrc}"
    cat > "${fw}/Versions/A/Resources/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>158.0.7.0</string></dict></plist>
PLIST
    # As Chromium's build does, only the first time.
    if [[ ! -L "${fw}/Versions/Current" ]]; then
      ln -sfn "A" "${fw}/Versions/Current"
      ln -sfn "Versions/Current/Chromium Embedded Framework" "${fw}/Chromium Embedded Framework"
      ln -sfn "Versions/Current/Resources" "${fw}/Resources"
    fi
  fi
done
`,
			)
			chmodSync(script, 0o755)
			return { script, outDir, fw, logFile }
		}

		it("stops build-cef.sh on missing patches at beginning, middle or end of either series and on internal whitespace", () => {
			const { dir, patchesDir, manifestPath } = makeTempWorkspace()
			try {
				const cefRoot = join(dir, "cef-root")
				const { src, cefCommit } = initFakeCheckouts(cefRoot)
				setManifestCommit(manifestPath, cefCommit)
				const { script } = makeMockAutomate(dir, cefRoot)
				const cases: ReadonlyArray<readonly [string, string]> = [
					["series", "missing.patch\nchr-a.patch\nchr-b.patch\n"],
					["series", "chr-a.patch\nmissing.patch\nchr-b.patch\n"],
					["series", "chr-a.patch\nchr-b.patch\nmissing.patch\n"],
					["cef-series", "missing.patch\ncef-a.patch\n"],
					["series", "chr-a.patch\nbad name.patch\n"],
				]
				for (const [seriesFile, content] of cases) {
					writeFileSync(join(patchesDir, "cef-series"), "cef-a.patch\ncef-b.patch\n")
					writeFileSync(join(patchesDir, "series"), "chr-a.patch\nchr-b.patch\n")
					writeFileSync(join(patchesDir, seriesFile), content)
					const ran = spawnSync("zsh", [join(ROOT, "scripts/build-cef.sh")], {
						encoding: "utf8",
						env: {
							...process.env,
							BARK_REPO_ROOT: dir,
							BARK_CEF_ROOT: cefRoot,
							BARK_CEF_AUTOMATE: script,
						},
					})
					expect(ran.status).not.toBe(0)
					// Must have exited before mutating the checkout.
					expect(readFileSync(join(src, "chr-a.txt"), "utf8")).toBe("old\n")
				}
			} finally {
				rmSync(dir, { recursive: true, force: true })
			}
		}, 30_000)

		it("packages a freshly built CEF with matching provenance and rejects packaging after a post-build patch edit", () => {
			const { dir, patchesDir, manifestPath } = makeTempWorkspace()
			try {
				const cefRoot = join(dir, "cef-root")
				const { cefCommit } = initFakeCheckouts(cefRoot)
				setManifestCommit(manifestPath, cefCommit)
				const { script, outDir } = makeMockAutomate(dir, cefRoot)
				const env = {
					...process.env,
					BARK_REPO_ROOT: dir,
					BARK_CEF_ROOT: cefRoot,
					BARK_CEF_AUTOMATE: script,
				}

				const built = spawnSync("zsh", [join(ROOT, "scripts/build-cef.sh")], {
					encoding: "utf8",
					env,
				})
				expect(built.status, built.stderr).toBe(0)

				const packed = spawnSync("zsh", [join(ROOT, "scripts/package-cef.sh")], {
					encoding: "utf8",
					env,
				})
				expect(packed.status, packed.stderr).toBe(0)
				const updated = JSON.parse(readFileSync(manifestPath, "utf8"))
				expect(updated.patchesSha256).toBe(computePatchesSha256(patchesDir))

				// Edit a patch after build-cef.sh: package-cef.sh MUST fail instead of crediting the uncompiled edit.
				writeFileSync(
					join(patchesDir, "chr-b.patch"),
					`Bug: 999999\n${readFileSync(join(patchesDir, "chr-b.patch"), "utf8")}`,
				)
				const stalePack = spawnSync("zsh", [join(ROOT, "scripts/package-cef.sh")], {
					encoding: "utf8",
					env,
				})
				expect(stalePack.status).not.toBe(0)
				expect(stalePack.stderr).toContain("differs from the patches compiled into this CEF")

				// Deleting provenance must also fail packaging.
				rmSync(join(outDir, "bark-cef-provenance.json"))
				const noProv = spawnSync("zsh", [join(ROOT, "scripts/package-cef.sh")], {
					encoding: "utf8",
					env,
				})
				expect(noProv.status).not.toBe(0)
				expect(noProv.stderr).toContain("Missing CEF build provenance")
			} finally {
				rmSync(dir, { recursive: true, force: true })
			}
		}, 30_000)

		const editManifest = (manifestPath: string, fields: Record<string, unknown>) => {
			const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
			writeFileSync(manifestPath, JSON.stringify({ ...manifest, ...fields }, null, "\t") + "\n")
		}

		it("builds on the manifest's Chromium, and never moves a checkout of another one, which automate-git would delete", () => {
			const { dir, manifestPath } = makeTempWorkspace()
			try {
				const cefRoot = join(dir, "cef-root")
				const { src, cefCommit } = initFakeCheckouts(cefRoot)
				const { script, logFile } = makeMockAutomate(dir, cefRoot)
				const build = () =>
					spawnSync("zsh", [join(ROOT, "scripts/build-cef.sh")], {
						encoding: "utf8",
						env: {
							...process.env,
							BARK_REPO_ROOT: dir,
							BARK_CEF_ROOT: cefRoot,
							BARK_CEF_AUTOMATE: script,
						},
					})

				editManifest(manifestPath, { cefCommit, chromiumCheckout: "160.0.8195.82" })
				const other = build()
				expect(other.status).toBe(1)
				expect(other.stderr).toContain("is Chromium 158.0.8127.108, not 160.0.8195.82")
				// Neither synced nor patched.
				expect(existsSync(logFile)).toBe(false)
				expect(readFileSync(join(src, "chr-a.txt"), "utf8")).toBe("old\n")

				editManifest(manifestPath, { chromiumCheckout: "158.0.8127.108" })
				const same = build()
				expect(same.status, same.stderr).toBe(0)
				const calls = readFileSync(logFile, "utf8").trim().split("\n")
				expect(calls).toHaveLength(2)
				for (const call of calls)
					expect(call).toContain("--chromium-checkout=refs/tags/158.0.8127.108")
			} finally {
				rmSync(dir, { recursive: true, force: true })
			}
		}, 30_000)

		it("puts a cef-fit patch on CEF's own checkout before automate-git reads it, and refuses a flag that would undo it", () => {
			const { dir, patchesDir, manifestPath } = makeTempWorkspace()
			try {
				const cefRoot = join(dir, "cef-root")
				const { src, cef } = initFakeCheckouts(cefRoot)
				const git = (...args: ReadonlyArray<string>) =>
					spawnSync("git", args, { encoding: "utf8" }).stdout.trim()
				const own = join(cefRoot, "cef/cef")
				git("clone", "-q", cef, own)
				const cefCommit = git("-C", own, "rev-parse", "HEAD")
				setManifestCommit(manifestPath, cefCommit)
				// A checkout left at another commit, with an edit of an older patch, and its copy in Chromium's.
				git(
					"-C",
					own,
					"-c",
					"user.name=T",
					"-c",
					"user.email=t@bark.invalid",
					"commit",
					"-qm",
					"x",
					"--allow-empty",
				)
				writeFileSync(join(own, "cef-a.txt"), "older\n")
				writeFileSync(
					join(patchesDir, "cef-fit-a.patch"),
					readFileSync(join(patchesDir, "cef-a.patch"), "utf8"),
				)
				writeFileSync(join(patchesDir, "cef-series"), "cef-fit-a.patch\ncef-b.patch\n")
				rmSync(join(patchesDir, "cef-a.patch"))

				const { script, logFile } = makeMockAutomate(dir, cefRoot)
				// What automate-git does with a CEF checkout it finds: copies it into Chromium's when it is not there.
				writeFileSync(
					script,
					readFileSync(script, "utf8").replace(
						"set -euo pipefail\n",
						`set -euo pipefail\n[[ -d "${src}/cef" ]] || cp -R "${own}" "${src}/cef"\n`,
					),
				)
				const build = (...flags: ReadonlyArray<string>) =>
					spawnSync("zsh", [join(ROOT, "scripts/build-cef.sh"), ...flags], {
						encoding: "utf8",
						env: {
							...process.env,
							BARK_REPO_ROOT: dir,
							BARK_CEF_ROOT: cefRoot,
							BARK_CEF_AUTOMATE: script,
						},
					})

				for (const flag of ["--force-update", "--force-clean", "--force-patch-update"]) {
					const forced = build(flag)
					expect(forced.status).toBe(2)
					expect(forced.stderr).toContain(`${flag} undoes cef-fit-a.patch`)
					expect(existsSync(logFile)).toBe(false)
				}

				for (const _again of [1, 2]) {
					const built = build()
					expect(built.status, built.stderr).toBe(0)
					expect(built.stdout).toContain("Already applied: cef-fit-a.patch")
					for (const checkout of [own, cef])
						expect(readFileSync(join(checkout, "cef-a.txt"), "utf8")).toBe("new-cef-a\n")
				}
			} finally {
				rmSync(dir, { recursive: true, force: true })
			}
		}, 30_000)

		it("puts a patch on the files of one before it, on a fresh checkout and on one that has both", () => {
			const { dir, patchesDir, manifestPath } = makeTempWorkspace()
			try {
				const cefRoot = join(dir, "cef-root")
				const { cef, cefCommit } = initFakeCheckouts(cefRoot)
				setManifestCommit(manifestPath, cefCommit)
				const head = "Bark: x.\n\nUpstream-Status: Inappropriate (test)\nOwner: bark-chromium\n\n"
				writeFileSync(
					join(patchesDir, "cef-b.patch"),
					`${head}diff --git a/made.txt b/made.txt\nnew file mode 100644\n--- /dev/null\n+++ b/made.txt\n@@ -0,0 +1 @@\n+made\n`,
				)
				writeFileSync(
					join(patchesDir, "cef-c.patch"),
					`${head}diff --git a/made.txt b/made.txt\n--- a/made.txt\n+++ b/made.txt\n@@ -1 +1 @@\n-made\n+changed\n`,
				)
				writeFileSync(join(patchesDir, "cef-series"), "cef-a.patch\ncef-b.patch\ncef-c.patch\n")
				const { script } = makeMockAutomate(dir, cefRoot)
				for (const said of ["Applied", "Already applied"]) {
					const built = spawnSync("zsh", [join(ROOT, "scripts/build-cef.sh")], {
						encoding: "utf8",
						env: {
							...process.env,
							BARK_REPO_ROOT: dir,
							BARK_CEF_ROOT: cefRoot,
							BARK_CEF_AUTOMATE: script,
						},
					})
					expect(built.status, built.stderr).toBe(0)
					for (const name of ["cef-a", "cef-b", "cef-c", "chr-a", "chr-b"])
						expect(built.stdout).toContain(`${said}: ${name}.patch`)
					expect(readFileSync(join(cef, "made.txt"), "utf8")).toBe("changed\n")
				}
			} finally {
				rmSync(dir, { recursive: true, force: true })
			}
		}, 30_000)

		it("has CEF patch Chromium before Bark does, once, and stops when CEF's patches change under Bark's", () => {
			const { dir, manifestPath } = makeTempWorkspace()
			try {
				const cefRoot = join(dir, "cef-root")
				const { src, cef, cefCommit } = initFakeCheckouts(cefRoot)
				setManifestCommit(manifestPath, cefCommit)
				const { script } = makeMockAutomate(dir, cefRoot)
				const told = join(dir, "told.log")
				writeFileSync(
					script,
					`${readFileSync(script, "utf8")}print -r -- "\${BARK_CEF_PATCHED:-}" >> "${told}"\n`,
				)
				const build = () =>
					spawnSync("zsh", [join(ROOT, "scripts/build-cef.sh")], {
						encoding: "utf8",
						env: {
							...process.env,
							BARK_REPO_ROOT: dir,
							BARK_CEF_ROOT: cefRoot,
							BARK_CEF_AUTOMATE: script,
						},
					})
				for (const _again of [1, 2]) {
					const built = build()
					expect(built.status, built.stderr).toBe(0)
				}
				// Once over two builds, and it found Chromium as it was before Bark's patches.
				expect(readFileSync(join(src, "patched.log"), "utf8")).toBe("old\n")
				expect(readFileSync(join(src, "chr-a.txt"), "utf8")).toBe("new-chr-a\n")
				// Each build syncs, then compiles, and only the compile is told that CEF's patches are in.
				expect(readFileSync(told, "utf8")).toBe("\n1\n\n1\n")

				writeFileSync(join(cef, "patch/patches/own.patch"), "changed\n")
				const changed = build()
				expect(changed.status).toBe(1)
				expect(changed.stderr).toContain("on other patches of CEF's than")
			} finally {
				rmSync(dir, { recursive: true, force: true })
			}
		}, 30_000)

		it("packages a CEF newer than the crate only when it has the crate's API, and only of the manifest's Chromium", () => {
			const { dir, manifestPath } = makeTempWorkspace()
			try {
				const cefRoot = join(dir, "cef-root")
				const { cefCommit } = initFakeCheckouts(cefRoot)
				const { script } = makeMockAutomate(dir, cefRoot)
				const env = {
					...process.env,
					BARK_REPO_ROOT: dir,
					BARK_CEF_ROOT: cefRoot,
					BARK_CEF_AUTOMATE: script,
				}
				const run = (name: string) =>
					spawnSync("zsh", [join(ROOT, "scripts", name)], { encoding: "utf8", env })
				const crate = { cef: "157.0.1", api: 15700, apiHash: MOCK_API_HASH }

				editManifest(manifestPath, { cefCommit, crate })
				const built = run("build-cef.sh")
				expect(built.status, built.stderr).toBe(0)
				const packed = run("package-cef.sh")
				expect(packed.status, packed.stderr).toBe(0)

				// Its hash for the API version is not the crate's: the API changed.
				editManifest(manifestPath, { crate: { ...crate, apiHash: "b".repeat(40) } })
				const changed = run("package-cef.sh")
				expect(changed.status).toBe(1)
				expect(changed.stderr).toContain("the crate cannot run on it")

				// It no longer has the API version at all.
				editManifest(manifestPath, { crate: { ...crate, api: 13300 } })
				const gone = run("package-cef.sh")
				expect(gone.status).toBe(1)
				expect(gone.stderr).toContain('has hash "" for CEF API 13300')

				editManifest(manifestPath, { crate, chromiumCheckout: "158.0.8127.200" })
				const older = run("package-cef.sh")
				expect(older.status).toBe(1)
				expect(older.stderr).toContain(
					"is Chromium 158.0.8127.108, chromium/cef-build.json asks for 158.0.8127.200",
				)
			} finally {
				rmSync(dir, { recursive: true, force: true })
			}
		}, 30_000)

		it("rejects non-building or checkout-overriding flags, verifies checkout HEAD, snapshots patches immutably, and validates staged binary and Versions/Current", () => {
			const { dir, patchesDir, manifestPath } = makeTempWorkspace()
			try {
				const cefRoot = join(dir, "cef-root")
				const { src, cefCommit } = initFakeCheckouts(cefRoot)
				setManifestCommit(manifestPath, cefCommit)
				const { script, outDir, fw, logFile } = makeMockAutomate(dir, cefRoot)
				const env = {
					...process.env,
					BARK_REPO_ROOT: dir,
					BARK_CEF_ROOT: cefRoot,
					BARK_CEF_AUTOMATE: script,
				}

				// First do a real build with --force-update so we verify flag routing and produce a pre-existing binary.
				const built = spawnSync("zsh", [join(ROOT, "scripts/build-cef.sh"), "--force-update"], {
					encoding: "utf8",
					env,
				})
				expect(built.status, built.stderr).toBe(0)
				const calls = readFileSync(logFile, "utf8").trim().split("\n")
				expect(calls).toHaveLength(2)
				expect(calls[0]).toContain("--no-build")
				expect(calls[0]).toContain("--force-update")
				expect(calls[1]).toContain("--no-update")
				expect(calls[1]).not.toContain("--force-update")

				const provPath = join(outDir, "bark-cef-provenance.json")
				const originalProv = readFileSync(provPath, "utf8")

				// Edit a patch and try disallowed flags: all must exit 2 without touching provenance.
				writeFileSync(
					join(patchesDir, "chr-a.patch"),
					`Bug: 12345\n${readFileSync(join(patchesDir, "chr-a.patch"), "utf8")}`,
				)
				for (const badFlag of [
					"--help",
					"-h",
					"--dry-run",
					"--no-build",
					"--no-update",
					"--no-release-build",
					"--no-distrib",
					"--jobs=4",
					"--quiet",
					"--no-pgo-profiles",
					"--branch=9999",
					"--checkout=1111111111111111111111111111111111111111",
					"--url=https://example.invalid/cef.git",
				]) {
					const ran = spawnSync("zsh", [join(ROOT, "scripts/build-cef.sh"), badFlag], {
						encoding: "utf8",
						env,
					})
					expect(ran.status).toBe(2)
					expect(ran.stderr).toContain("unsupported or unsafe automate-git flag")
					expect(readFileSync(provPath, "utf8")).toBe(originalProv)
				}

				// Verify src/cef HEAD mismatch is rejected before patching or compiling.
				setManifestCommit(manifestPath, "3".repeat(40))
				const wrongHead = spawnSync("zsh", [join(ROOT, "scripts/build-cef.sh")], {
					encoding: "utf8",
					env,
				})
				expect(wrongHead.status).not.toBe(0)
				expect(wrongHead.stderr).toContain(`is at ${cefCommit}, not chromium/cef-build.json's`)
				setManifestCommit(manifestPath, cefCommit)

				// Simulate a no-op automate command that exits 0 without producing a fresh binary:
				// build-cef.sh removes the pre-existing binary before phase 2 and MUST fail without writing provenance.
				const noopScript = join(dir, "noop-automate.sh")
				writeFileSync(noopScript, "#!/bin/zsh\nexit 0\n")
				chmodSync(noopScript, 0o755)
				spawnSync("git", ["-C", src, "checkout", "--", "."])
				const noopRun = spawnSync("zsh", [join(ROOT, "scripts/build-cef.sh")], {
					encoding: "utf8",
					env: { ...env, BARK_CEF_AUTOMATE: noopScript },
				})
				expect(noopRun.status).not.toBe(0)
				expect(noopRun.stderr).toContain("build did not produce a fresh framework binary")
				expect(existsSync(provPath)).toBe(false)

				// Simulate a mid-sync patch edit during phase 1 AND a mid-build manifest edit during phase 2:
				// build-cef.sh must apply & stamp the immutable pre-phase-1 snapshot and pre-build cefCommit.
				const preSyncPatchesSha = computePatchesSha256(patchesDir)
				const mutatingScript = join(dir, "mutating-automate.sh")
				writeFileSync(
					mutatingScript,
					`#!/bin/zsh
set -euo pipefail
"${script}" "$@"
for arg in "$@"; do
  if [[ $arg == --no-build ]]; then
    printf '\n' >> "${join(patchesDir, "chr-b.patch")}"
  fi
  if [[ $arg == --force-build ]]; then
    bun -e '
      const p = process.argv[1]
      const m = await Bun.file(p).json()
      m.cefCommit = "2".repeat(40)
      await Bun.write(p, JSON.stringify(m, null, "\\t") + "\\n")
    ' "${manifestPath}"
  fi
done
`,
				)
				chmodSync(mutatingScript, 0o755)
				const midEditBuild = spawnSync("zsh", [join(ROOT, "scripts/build-cef.sh")], {
					encoding: "utf8",
					env: { ...env, BARK_CEF_AUTOMATE: mutatingScript },
				})
				expect(midEditBuild.status, midEditBuild.stderr).toBe(0)
				const stamped = JSON.parse(readFileSync(provPath, "utf8"))
				expect(stamped.cefCommit).toBe(cefCommit)
				expect(stamped.patchesSha256).toBe(preSyncPatchesSha)

				// package-cef.sh must reject because manifest moved to 2222... while provenance bound cefCommit.
				const driftedPack = spawnSync("zsh", [join(ROOT, "scripts/package-cef.sh")], {
					encoding: "utf8",
					env,
				})
				expect(driftedPack.status).not.toBe(0)
				expect(driftedPack.stderr).toContain("Built CEF provenance is for branch 8127")

				// Restore manifest commit & rebuild cleanly to test package-cef.sh Versions/Current and symlink checks.
				setManifestCommit(manifestPath, cefCommit)
				spawnSync("git", ["-C", src, "checkout", "--", "."])
				const cleanBuild = spawnSync("zsh", [join(ROOT, "scripts/build-cef.sh")], {
					encoding: "utf8",
					env,
				})
				expect(cleanBuild.status, cleanBuild.stderr).toBe(0)
				expect(existsSync(join(fw, "Chromium Embedded Framework"))).toBe(true)

				// 1. Versions/Current pointing to another directory -> rejected.
				mkdirSync(join(fw, "Versions/B"), { recursive: true })
				rmSync(join(fw, "Versions/Current"))
				symlinkSync("B", join(fw, "Versions/Current"))
				const wrongCurrent = spawnSync("zsh", [join(ROOT, "scripts/package-cef.sh")], {
					encoding: "utf8",
					env,
				})
				expect(wrongCurrent.status).not.toBe(0)
				expect(wrongCurrent.stderr).toContain("is missing, dangling, or does not point to Versions/A")

				// 2. Dangling Versions/Current -> rejected.
				rmSync(join(fw, "Versions/Current"))
				symlinkSync("DoesNotExist", join(fw, "Versions/Current"))
				const danglingCurrent = spawnSync("zsh", [join(ROOT, "scripts/package-cef.sh")], {
					encoding: "utf8",
					env,
				})
				expect(danglingCurrent.status).not.toBe(0)
				expect(danglingCurrent.stderr).toContain(
					"is missing, dangling, or does not point to Versions/A",
				)

				// 3. Missing Versions/Current -> rejected.
				rmSync(join(fw, "Versions/Current"))
				const missingCurrent = spawnSync("zsh", [join(ROOT, "scripts/package-cef.sh")], {
					encoding: "utf8",
					env,
				})
				expect(missingCurrent.status).not.toBe(0)
				expect(missingCurrent.stderr).toContain(
					"is missing, dangling, or does not point to Versions/A",
				)

				// 4. Restore Versions/Current -> A, but replace Versions/A binary with a symlink -> rejected.
				symlinkSync("A", join(fw, "Versions/Current"))
				const versionABin = join(fw, "Versions/A/Chromium Embedded Framework")
				const realBinCopy = join(dir, "relocated-cef-binary")
				writeFileSync(realBinCopy, readFileSync(versionABin))
				rmSync(versionABin)
				symlinkSync(realBinCopy, versionABin)
				const symlinkBin = spawnSync("zsh", [join(ROOT, "scripts/package-cef.sh")], {
					encoding: "utf8",
					env,
				})
				expect(symlinkBin.status).not.toBe(0)
				expect(symlinkBin.stderr).toContain("is not a regular non-symlink file")
			} finally {
				rmSync(dir, { recursive: true, force: true })
			}
		}, 30_000)
	},
)
