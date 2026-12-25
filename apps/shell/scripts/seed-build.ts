/**
 * Starts a new worktree's native build from one another worktree of this repo has finished: the crates from
 * registries and git, compiled, and Chromium's framework, downloaded and unpacked. They are cloned (`cp -c`),
 * so on APFS they take no room of their own and neither checkout sees what the other writes. The other
 * worktree is only read: nothing is cloned through a link or to outside this checkout, and a clone that would
 * lead a later build back there (a link, CMake's cache of absolute paths) is not kept.
 */
import { spawnSync } from "node:child_process"
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs"
import { basename, dirname, join, relative, resolve, sep } from "node:path"
import type { BuildLock } from "./build-lock.ts"

/** Where a build is kept in a checkout, and the lock on it (`rune.ts`). */
const RUNE = "apps/shell/dist/rune"
const RELEASE = `${RUNE}/release`
/** What compiled the release folder beside it, from its first crate on (`recordToolchain`). */
const TOOLCHAIN = `${RUNE}/.toolchain`
const CARGO_LOCK = "apps/ui/native/rune/Cargo.lock"
/** What Cargo locks in a target folder while it builds, tests or lints there, by its version. */
const CARGO_LOCKS = [".cargo-lock", ".cargo-build-lock", ".cargo-artifact-lock"]
/**
 * What Cargo made of this repo's own crates (`bark-*` and `widget`). It tells whether those are up to date
 * by their files' times, which say nothing across checkouts: a file older than another checkout's build may
 * still be another file. So they are left behind and compiled here. Registry and git crates go by version.
 */
const OWN = /^(lib)?(bark[-_]|widget\b)/

const time = (path: string) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0
const text = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "")

/** The other worktrees of the repo `root` is a checkout of. */
export const otherWorktrees = (root: string): ReadonlyArray<string> => {
	const listed = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: root, encoding: "utf8" })
	if (listed.status !== 0) return []
	const here = realpathSync(root)
	return listed.stdout
		.split("\n")
		.filter((line) => line.startsWith("worktree "))
		.map((line) => line.slice("worktree ".length))
		.filter((path) => existsSync(path) && realpathSync(path) !== here)
}

/** Whether `path` is `folder` or in it, as written. */
const within = (folder: string, path: string) => path === folder || path.startsWith(folder + sep)

/** Whether `path`, or the nearest folder above it that is there, is really in `root`, links followed. */
const reallyIn = (root: string, path: string): boolean =>
	lstatSync(path, { throwIfNoEntry: false })
		? existsSync(path) && within(realpathSync(root), realpathSync(path))
		: reallyIn(root, dirname(path))

/**
 * Makes a clone safe to build in: gives whether it holds no link that leaves it, and removes the crates
 * built with CMake, whose cache and build files name the folder they were made in by its full path.
 */
const detach = (copy: string): boolean => {
	const cmake = new Set<string>()
	for (const entry of readdirSync(copy, { recursive: true, withFileTypes: true })) {
		const path = join(entry.parentPath, entry.name)
		if (entry.isSymbolicLink() && !within(copy, resolve(entry.parentPath, readlinkSync(path))))
			return false
		// `build/<crate>`, the crate's folder in either layout.
		if (entry.name === "CMakeCache.txt")
			cmake.add(join(copy, ...relative(copy, path).split(sep).slice(0, 2)))
	}
	for (const crate of cmake) rmSync(crate, { recursive: true, force: true })
	return true
}

/** The variables that change what a compiler makes: those Cargo, rustc, the `cc` crate and clang read. */
const COMPILES = new RegExp(
	[
		"^((TARGET|HOST)_)?(CC|CXX|AR|RANLIB|CFLAGS|CXXFLAGS|CPPFLAGS|ARFLAGS|LDFLAGS)(_.*)?$",
		"^(RUSTFLAGS|RUSTC.*|RUSTUP_TOOLCHAIN|CARGO_ENCODED_RUSTFLAGS|CARGO_(PROFILE|TARGET)_.*)$",
		"^CARGO_BUILD_(RUST|TARGET).*$",
		"^(MACOSX_DEPLOYMENT_TARGET|SDKROOT|DEVELOPER_DIR|TOOLCHAINS|CPATH|LIBRARY_PATH|.*_INCLUDE_PATH)$",
		"^(CRATE_CC|AWS_LC)_.*$",
	].join("|"),
)

/**
 * What a build in the environment `env` compiles with: the Rust compiler, the SDK and clang of the Xcode in
 * use, and the variables that change what they make. None when one of them cannot be told.
 */
export const toolchain = (env: NodeJS.ProcessEnv): string | undefined => {
	const said = [
		["rustc", "-vV"],
		["xcrun", "--show-sdk-build-version"],
		["xcrun", "clang", "--version"],
	].map(([command = "", ...args]) => {
		const result = spawnSync(command, args, { env, encoding: "utf8" })
		return result.status === 0 ? result.stdout.trim() : ""
	})
	if (said.includes("")) return undefined
	const variables = Object.entries(env)
		.filter(([name]) => COMPILES.test(name))
		.map(([name, value]) => `${name}=${value}`)
		.toSorted()
	return [...said, ...variables].join("\n") + "\n"
}

/**
 * Records, before a build in the checkout at `root`, what it compiles with. Cargo compiles a crate's C code
 * again for neither a new Xcode nor a new SDK, so a build begun with another toolchain, or with one no record
 * tells of, holds some of each: it loses its record for good, until its release folder is made anew.
 */
export const recordToolchain = (root: string, current: string | undefined) => {
	const record = join(root, TOOLCHAIN)
	if (!reallyIn(root, record)) return
	if (existsSync(join(root, RELEASE)) || current === undefined) {
		if (current === undefined || text(record) !== current) rmSync(record, { force: true })
		return
	}
	mkdirSync(dirname(record), { recursive: true })
	writeFileSync(record, current)
}

/** Clones `path` of the checkout `from` into the one at `to`: made beside it, tidied, then renamed there. */
const clone = (from: string, to: string, path: string): boolean => {
	const source = join(from, path)
	const target = join(to, path)
	if (lstatSync(source).isSymbolicLink() || !reallyIn(from, source) || !reallyIn(to, target)) return false
	mkdirSync(dirname(target), { recursive: true })
	// Another volume can share no blocks, and a real copy of gigabytes is what this is to avoid.
	if (statSync(source).dev !== statSync(dirname(target)).dev) return false
	// What an interrupted clone left. No other is being made: the build here holds this checkout's lock.
	for (const entry of readdirSync(dirname(target)))
		if (/^\.\d+\./.test(entry) && entry.endsWith(`.${basename(target)}`))
			rmSync(join(dirname(target), entry), { recursive: true, force: true })
	const copy = join(dirname(target), `.${process.pid}.${basename(target)}`)
	const cloned = spawnSync("cp", ["-cRp", source, copy], { stdio: "ignore" }).status === 0 && detach(copy)
	if (cloned) {
		if (path === RELEASE) dropOwnCrates(copy)
		renameSync(copy, target)
	} else rmSync(copy, { recursive: true, force: true })
	return cloned
}

/** Removes this repo's own crates from a cloned release folder, in either layout Cargo has had. */
const dropOwnCrates = (release: string) => {
	for (const folder of ["", "build", "deps", ".fingerprint", "examples", "incremental"]) {
		const path = join(release, folder)
		if (!existsSync(path)) continue
		for (const entry of readdirSync(path))
			if (OWN.test(entry)) rmSync(join(path, entry), { recursive: true, force: true })
	}
}

/** The framework folders of a checkout's downloads: `<CEF version>/cef_macos_aarch64`. */
const frameworks = (root: string) => {
	const cef = join(root, RUNE, "cef")
	if (!existsSync(cef)) return []
	return (
		readdirSync(cef)
			.map((version) => `${RUNE}/cef/${version}/cef_macos_aarch64`)
			// Written last, once the download is unpacked.
			.filter((path) => existsSync(join(root, path, "archive.json")))
	)
}

/**
 * Clones what the checkout at `root` lacks from the worktrees that have it: those of the same `Cargo.lock`
 * first, then the last built. Compiled crates come only from a build recorded as `current`'s, the toolchain
 * here (`toolchain`). `tryLock` takes a lock no one holds, or none: a worktree that is building is passed
 * over. Gives what it cloned, and from where.
 */
export const seedBuild = (
	root: string,
	worktrees: ReadonlyArray<string>,
	current: string | undefined,
	tryLock: (path: string) => BuildLock | undefined,
): ReadonlyArray<{ readonly path: string; readonly from: string }> => {
	const lockfile = text(join(root, CARGO_LOCK))
	const sameLock = (worktree: string) => Number(text(join(worktree, CARGO_LOCK)) === lockfile)
	const built = worktrees
		.filter((worktree) => existsSync(join(worktree, RELEASE, "bark-rune")))
		.sort(
			(a, b) =>
				sameLock(b) - sameLock(a) ||
				time(join(b, RELEASE, "bark-rune")) - time(join(a, RELEASE, "bark-rune")),
		)
	// The checksum `scripts/fetch-cef.sh` keeps Bark's own build of the framework by.
	const sha256 = /"arm64":\s*\{[^{}]*"sha256":\s*"([0-9a-f]{64})"/.exec(
		text(join(root, "chromium/cef-build.json")),
	)?.[1]
	const engine = sha256 === undefined ? [] : [`apps/shell/dist/cef-builds/${sha256}`]

	const sameToolchain = (worktree: string) =>
		current !== undefined && text(join(worktree, TOOLCHAIN)) === current

	const seeded: Array<{ path: string; from: string }> = []
	const wantsRelease = !existsSync(join(root, RELEASE))
	const wantsFramework = frameworks(root).length === 0
	for (const worktree of built) {
		const has = (path: string) =>
			seeded.some((each) => each.path === path) || existsSync(join(root, path))
		const missing = [
			...(wantsRelease && sameToolchain(worktree) ? [RELEASE] : []),
			...(wantsFramework && sameLock(worktree) ? frameworks(worktree) : []),
			...engine,
		].filter((path) => !has(path) && existsSync(join(worktree, path)))
		if (missing.length === 0) continue
		const locks: Array<BuildLock> = []
		const free = [
			join(worktree, RUNE, ".build-lock"),
			...CARGO_LOCKS.map((name) => join(worktree, RELEASE, name)),
		]
			.filter((path) => existsSync(path))
			.every((path) => {
				const lock = tryLock(path)
				if (lock) locks.push(lock)
				return lock !== undefined
			})
		if (free)
			for (const path of missing) {
				// Again, now that no build can change it.
				if (path === RELEASE && !sameToolchain(worktree)) continue
				if (clone(worktree, root, path)) seeded.push({ path, from: worktree })
			}
		for (const lock of locks) lock.release()
	}
	return seeded
}
