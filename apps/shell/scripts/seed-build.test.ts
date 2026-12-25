import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { BuildLock } from "./build-lock.ts"
import { recordToolchain, seedBuild, toolchain } from "./seed-build.ts"

const SHA = "a".repeat(64)
const HERE = "rustc 1.100.0\n26C57\n"
const TOOLCHAIN = "apps/shell/dist/rune/.toolchain"
const RELEASE = "apps/shell/dist/rune/release"
const CEF = "apps/shell/dist/rune/cef/158.0.7/cef_macos_aarch64"
const ENGINE = `apps/shell/dist/cef-builds/${SHA}`

const folders: Array<string> = []
afterEach(() => {
	for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

const checkout = (files: Record<string, string>) => {
	const root = mkdtempSync(join(tmpdir(), "bark-seed-"))
	folders.push(root)
	for (const [path, content] of Object.entries({
		"chromium/cef-build.json": JSON.stringify({ arm64: { sha256: SHA } }),
		"apps/ui/native/rune/Cargo.lock": "lock 1",
		...files,
	})) {
		mkdirSync(dirname(join(root, path)), { recursive: true })
		writeFileSync(join(root, path), content)
	}
	return root
}
/** A worktree with a finished build, whose crates say `name`. */
const built = (name: string, files: Record<string, string> = {}) =>
	checkout({
		[`${RELEASE}/bark-rune`]: name,
		[TOOLCHAIN]: HERE,
		[`${RELEASE}/build/serde/1/out/libserde.rlib`]: name,
		[`${RELEASE}/build/bark-rune/1/out/bark_rune`]: name,
		[`${RELEASE}/deps/libbark_chromium-1.rlib`]: name,
		[`${RELEASE}/.fingerprint/widget-1/lib`]: name,
		[`${CEF}/archive.json`]: name,
		[`${ENGINE}/framework`]: name,
		...files,
	})
/** Every file in `root`: what it holds, and when it was last written. */
const snapshot = (root: string) =>
	readdirSync(root, { recursive: true, encoding: "utf8" })
		.toSorted()
		.map((path) => {
			const file = lstatSync(join(root, path))
			return [path, file.mtimeMs, file.isFile() ? read(root, path) : ""]
		})
const free = (): BuildLock => ({ release: () => {} })
const read = (root: string, path: string) => readFileSync(join(root, path), "utf8")
const serde = `${RELEASE}/build/serde/1/out/libserde.rlib`

describe.skipIf(process.platform !== "darwin")("seedBuild", () => {
	it("clones the crates and Chromium, and leaves this repo's own crates to be compiled", () => {
		const root = checkout({})
		const other = built("other")
		expect(seedBuild(root, [other], HERE, free)).toEqual([
			{ path: RELEASE, from: other },
			{ path: CEF, from: other },
			{ path: ENGINE, from: other },
		])
		expect(read(root, serde)).toBe("other")
		for (const own of [
			"bark-rune",
			"build/bark-rune",
			"deps/libbark_chromium-1.rlib",
			".fingerprint/widget-1",
		]) {
			expect(existsSync(join(root, RELEASE, own))).toBe(false)
			expect(existsSync(join(other, RELEASE, own))).toBe(true)
		}
	})

	it("prefers a worktree of the same Cargo.lock to one built later", () => {
		const same = built("same")
		const later = built("later", { "apps/ui/native/rune/Cargo.lock": "lock 2" })
		utimesSync(join(same, RELEASE, "bark-rune"), 1, 1)
		const root = checkout({})
		seedBuild(root, [later, same], HERE, free)
		expect(read(root, serde)).toBe("same")
	})

	it("passes over a worktree that is building, and gives back the locks it took", () => {
		const busy = built("busy", { [`${RELEASE}/.cargo-lock`]: "" })
		const root = checkout({})
		let held = 0
		const tryLock = (path: string): BuildLock | undefined => {
			if (path === join(busy, RELEASE, ".cargo-lock")) return undefined
			held++
			return { release: () => void held-- }
		}
		expect(seedBuild(root, [busy], HERE, tryLock)).toEqual([])
		expect(existsSync(join(root, RELEASE))).toBe(false)
		expect(held).toBe(0)
	})

	it("leaves what the checkout has, and fetches only the engine it lacks", () => {
		const root = built("mine")
		rmSync(join(root, ENGINE), { recursive: true })
		const other = built("other")
		expect(seedBuild(root, [other], HERE, free)).toEqual([{ path: ENGINE, from: other }])
		expect(read(root, serde)).toBe("mine")
	})

	it("writes nothing in the worktree it clones from, then or when the clone is built in", () => {
		const other = built("other")
		const before = snapshot(other)
		const root = checkout({})
		seedBuild(root, [other], HERE, free)
		for (const path of [serde, `${CEF}/archive.json`, `${ENGINE}/framework`])
			writeFileSync(join(root, path), "rebuilt")
		expect(snapshot(other)).toEqual(before)
	})

	it("clones no build that is a link, or holds one out of it", () => {
		const linked = built("linked")
		const real = mkdtempSync(join(tmpdir(), "bark-seed-"))
		folders.push(real)
		renameSync(join(linked, RELEASE), join(real, "release"))
		symlinkSync(join(real, "release"), join(linked, RELEASE))
		const holds = built("holds")
		symlinkSync(join(holds, serde), join(holds, RELEASE, "build/serde/link"))
		const before = [snapshot(real), snapshot(holds)]
		const root = checkout({})
		seedBuild(root, [linked, holds], HERE, free)
		expect(existsSync(join(root, RELEASE))).toBe(false)
		expect(readdirSync(join(root, "apps/shell/dist/rune"))).toEqual(["cef"])
		expect([snapshot(real), snapshot(holds)]).toEqual(before)
	})

	it("writes nothing through a link in this checkout", () => {
		const cache = mkdtempSync(join(tmpdir(), "bark-seed-"))
		folders.push(cache)
		const root = checkout({ "apps/shell/package.json": "{}" })
		symlinkSync(cache, join(root, "apps/shell/dist"))
		expect(seedBuild(root, [built("other")], HERE, free)).toEqual([])
		expect(readdirSync(cache)).toEqual([])
	})

	it("leaves crates built with CMake behind, whose files name the other worktree", () => {
		const other = built("other", {
			[`${RELEASE}/build/cef-dll-sys/1/out/build/CMakeCache.txt`]: "/other",
		})
		const root = checkout({})
		seedBuild(root, [other], HERE, free)
		expect(readdirSync(join(root, RELEASE, "build"))).toEqual(["serde"])
	})

	// `node_modules` links into Bun's install, which every checkout on the machine shares.
	it("leaves node_modules alone, and removes links to a shared install without touching it", () => {
		const shared = mkdtempSync(join(tmpdir(), "bark-seed-"))
		folders.push(shared)
		mkdirSync(join(shared, "effect"))
		writeFileSync(join(shared, "effect/index.js"), "shared")
		const before = snapshot(shared)
		const other = built("other")
		mkdirSync(join(other, "node_modules"))
		symlinkSync(join(shared, "effect"), join(other, "node_modules/effect"))
		// Where the clean-up of this repo's own crates looks, and deeper in one.
		symlinkSync(join(shared, "effect"), join(other, RELEASE, "build/bark-linked"))
		symlinkSync(join(shared, "effect"), join(other, RELEASE, "build/bark-rune/1/effect"))
		const root = checkout({})
		expect(seedBuild(root, [other], HERE, free).map(({ path }) => path)).toEqual([CEF, ENGINE])
		expect(existsSync(join(root, "node_modules"))).toBe(false)
		expect(readdirSync(join(root, "apps/shell/dist/rune"))).toEqual(["cef"])
		expect(snapshot(shared)).toEqual(before)
		expect(lstatSync(join(other, "node_modules/effect")).isSymbolicLink()).toBe(true)
	})

	it("clones no crates another toolchain compiled, or one no record tells of, nor any when it cannot tell its own", () => {
		const cloned = (worktree: string, current: string | undefined) =>
			seedBuild(checkout({}), [worktree], current, free).map(({ path }) => path)
		expect(cloned(built("another", { [TOOLCHAIN]: "rustc 1.100.0\n27B2\n" }), HERE)).toEqual([
			CEF,
			ENGINE,
		])
		const unknown = built("unknown")
		rmSync(join(unknown, TOOLCHAIN))
		expect(cloned(unknown, HERE)).toEqual([CEF, ENGINE])
		expect(cloned(unknown, undefined)).toEqual([CEF, ENGINE])
	})

	it("clones no crates compiled with another Xcode, by what the tools here say", () => {
		const tools = fakeTools()
		const other = built("other", { [TOOLCHAIN]: toolchain(tools.env) ?? "" })
		const cloned = () =>
			seedBuild(checkout({}), [other], toolchain(tools.env), free).map(({ path }) => path)
		expect(cloned()).toEqual([RELEASE, CEF, ENGINE])
		tools.say("sdk", "27B2")
		expect(cloned()).toEqual([CEF, ENGINE])
	})

	it("takes no framework from a worktree of another Cargo.lock, nor a build of the engine not named here", () => {
		const other = built("other", { "apps/ui/native/rune/Cargo.lock": "lock 2" })
		renameSync(join(other, ENGINE), join(other, `apps/shell/dist/cef-builds/${"b".repeat(64)}`))
		expect(seedBuild(checkout({}), [other], HERE, free).map(({ path }) => path)).toEqual([RELEASE])
	})

	it("takes no framework that is still being unpacked", () => {
		const other = built("other")
		rmSync(join(other, CEF, "archive.json"))
		writeFileSync(join(other, CEF, "half"), "")
		expect(seedBuild(checkout({}), [other], HERE, free).map(({ path }) => path)).toEqual([
			RELEASE,
			ENGINE,
		])
	})

	it("keeps nothing of a clone that fails part way, and tries the next worktree", () => {
		const broken = built("broken")
		chmodSync(join(broken, serde), 0)
		const root = checkout({})
		expect(seedBuild(root, [broken], HERE, free).map(({ path }) => path)).toEqual([CEF, ENGINE])
		expect(readdirSync(join(root, "apps/shell/dist/rune"))).toEqual(["cef"])
		expect(seedBuild(root, [broken, built("whole")], HERE, free).map(({ path }) => path)).toEqual([
			RELEASE,
		])
		expect(read(root, serde)).toBe("whole")
	})

	it("clears away a clone that was interrupted, and does not take it for a build", () => {
		const root = checkout({ "apps/shell/dist/rune/.123.release/build/serde/1/out/libserde.rlib": "half" })
		seedBuild(root, [built("other")], HERE, free)
		expect(readdirSync(join(root, "apps/shell/dist/rune")).toSorted()).toEqual(["cef", "release"])
		expect(read(root, serde)).toBe("other")
	})
})

/** Stand-ins for `rustc` and `xcrun` in a folder of their own, first on the PATH of `env`. */
const fakeTools = () => {
	const bin = checkout({ rustc: '#!/bin/sh\ncat "$0.says"\n', "rustc.says": "rustc 1.100.0" })
	writeFileSync(
		join(bin, "xcrun"),
		`#!/bin/sh\ncase $1 in clang) cat "$(dirname "$0")/clang.says" ;; *) cat "$(dirname "$0")/sdk.says" ;; esac\n`,
	)
	for (const tool of ["rustc", "xcrun"]) chmodSync(join(bin, tool), 0o755)
	const say = (tool: "rustc" | "sdk" | "clang", what: string) =>
		writeFileSync(join(bin, `${tool}.says`), what)
	say("sdk", "26C57")
	say("clang", "Apple clang version 21.0.0")
	return { say, bin, env: { PATH: `${bin}:/usr/bin:/bin`, MACOSX_DEPLOYMENT_TARGET: "13.0" } }
}

describe.skipIf(process.platform !== "darwin")("toolchain", () => {
	it("changes with the Rust compiler, the SDK, clang and the variables that change what they make", () => {
		const { env, say } = fakeTools()
		const all = [
			toolchain(env),
			toolchain({ ...env, MACOSX_DEPLOYMENT_TARGET: "14.0" }),
			toolchain({ ...env, RUSTFLAGS: "-Ctarget-cpu=native" }),
			toolchain({ ...env, CFLAGS_aarch64_apple_darwin: "-O1" }),
			toolchain({ ...env, SDKROOT: "/sdk" }),
			toolchain({ ...env, CARGO_PROFILE_RELEASE_LTO: "true" }),
		]
		say("sdk", "27B2")
		all.push(toolchain(env))
		say("clang", "Apple clang version 22.0.0")
		all.push(toolchain(env))
		say("rustc", "rustc 1.101.0")
		all.push(toolchain(env))
		expect(all).not.toContain(undefined)
		expect(new Set(all).size).toBe(all.length)
	})

	it("is the same whatever else is set, as how many jobs run", () => {
		const { env } = fakeTools()
		expect(toolchain({ ...env, CARGO_BUILD_JOBS: "4", BARK_HEADLESS: "1" })).toBe(toolchain(env))
	})

	it("is none when a tool says nothing or fails", () => {
		const { bin, env, say } = fakeTools()
		say("sdk", "")
		expect(toolchain(env)).toBeUndefined()
		say("sdk", "26C57")
		writeFileSync(join(bin, "rustc"), "#!/bin/sh\nexit 1\n")
		expect(toolchain(env)).toBeUndefined()
	})
})

describe.skipIf(process.platform !== "darwin")("recordToolchain", () => {
	const record = (root: string) => existsSync(join(root, TOOLCHAIN)) && read(root, TOOLCHAIN)

	it("records a new build's, and keeps it while it stays the same", () => {
		const root = checkout({})
		recordToolchain(root, HERE)
		expect(record(root)).toBe(HERE)
		mkdirSync(join(root, RELEASE))
		recordToolchain(root, HERE)
		expect(record(root)).toBe(HERE)
	})

	it("drops the record for good once another toolchain builds in the same folder", () => {
		const root = built("mine")
		recordToolchain(root, "another")
		expect(record(root)).toBe(false)
		recordToolchain(root, HERE)
		expect(record(root)).toBe(false)
		rmSync(join(root, RELEASE), { recursive: true })
		recordToolchain(root, HERE)
		expect(record(root)).toBe(HERE)
	})

	it("records nothing it cannot tell, and drops what was recorded", () => {
		const root = built("mine")
		recordToolchain(root, undefined)
		expect(record(root)).toBe(false)
	})
})
