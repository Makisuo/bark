import { afterAll, describe, expect, it } from "vitest"
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process"
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { zstdFrame } from "../fixtures/zstd-frame.ts"
import { applyPatch, makePatch } from "../update-patch.ts"
import { INSTALL_SCRIPT, supportsPreflight } from "./Updater.ts"

it("preflights both known update formats and falls back for unknown builds", () => {
	expect(supportsPreflight("2\n")).toBe(true)
	expect(supportsPreflight("1\n")).toBe(true)
	expect(supportsPreflight("")).toBe(false)
	expect(supportsPreflight("3")).toBe(false)
})

/**
 * Runs the installer as Bark's quit does, and gives how long it took, in milliseconds. `held` is a restart's
 * kept frame: its folder and the stand-in's process.
 */
const install = (bark: number, update: string, app: string, held?: { dir: string; pid: number }) => {
	const started = performance.now()
	const ran = spawnSync("/bin/sh", [
		"-c",
		INSTALL_SCRIPT,
		"bark-update",
		String(bark),
		update,
		app,
		"0",
		...(held ? [held.dir, String(held.pid)] : []),
	])
	return { status: ran.status, ms: performance.now() - started }
}

/**
 * An old app with a stand-in on screen, as Restart to Update starts it (`--hold`): a process of the old
 * app's native executable that writes `held` in the folder and stays until that goes. Its arguments name
 * the old app, as the real one's do.
 */
const appWithStandIn = (root: string) => {
	const app = join(root, "Applications", "Bark.app")
	const binary = join(app, "Contents", "MacOS", "Bark")
	const dir = join(root, "Handoff")
	mkdirSync(join(app, "Contents", "MacOS"), { recursive: true })
	mkdirSync(dir)
	writeFileSync(binary, '#!/bin/sh\ntouch "$2/held"\nwhile [ -e "$2/held" ]; do sleep 0.05; done\n', {
		mode: 0o755,
	})
	writeFileSync(join(app, "version"), "old")
	const standIn = spawn(binary, ["--hold", dir], { detached: true, stdio: "ignore" })
	standIn.unref()
	for (let tries = 0; tries < 40 && !existsSync(join(dir, "held")); tries++)
		spawnSync("/bin/sleep", ["0.05"])
	return { app, dir, pid: standIn.pid ?? 0 }
}

/**
 * The installer looks for the old executable in process arguments. Keep it there until the test closes
 * stdin, however long the installer takes to finish checking for exiting helpers.
 */
const reopen = (app: string) =>
	spawn("/bin/sh", ["-c", "read -r line", join(app, "Contents", "MacOS", "Bark")], {
		stdio: ["pipe", "ignore", "ignore"],
	})

// A reopened app forces all 20 process scans, which can take longer than Vitest's default five seconds.
const reopenOptions = { timeout: 15_000 }

/** Whether `pid` runs: a stand-in this test started, once it exits, is a zombie until the test reaps it. */
const running = (pid: number) => {
	const state = spawnSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim()
	return state !== "" && !state.startsWith("Z")
}

/** Whether `pid` has gone within a few of the stand-in's looks at its folder. */
const goneSoon = (pid: number) => {
	for (let tries = 0; tries < 20 && running(pid); tries++) spawnSync("/bin/sleep", ["0.05"])
	return !running(pid)
}

/** A Bark that takes half a second to quit, started apart from this process as the system starts Bark. */
const quitting = () =>
	Number(
		spawnSync("/bin/sh", ["-c", "sleep 0.5 >/dev/null 2>&1 & echo $!"], {
			encoding: "utf8",
		}).stdout.trim(),
	)

// Exercise the real app swap in the macOS CI job.
describe.runIf(process.platform === "darwin")("the update's installer", () => {
	describe("the stand-in that installs", () => {
		const root = mkdtempSync(join(tmpdir(), "Bark restart-"))
		afterAll(() => rmSync(root, { recursive: true, force: true }))
		const mac = join(import.meta.dirname, "../../native/macos")
		/** Compiles one of the native checks, which only the tests build. */
		const compiled = (check: string) => {
			const binary = join(root, check)
			execFileSync("swiftc", [
				"-parse-as-library",
				"-module-name",
				"BarkHost",
				...["Host", "Headless", "Handoff", "tests/" + check].map((file) =>
					join(mac, file + ".swift"),
				),
				"-o",
				binary,
			])
			return binary
		}

		/** An app, its update and a restart's folder, laid out as Bark's caches are. */
		const staged = (name: string) => {
			const folder = join(root, name)
			const app = join(folder, "Bark.app")
			const update = join(folder, "Updates", "Bark-2.0.0", "Bark.app")
			const dir = join(folder, "Handoff")
			const resources = join(update, "Contents", "Resources", "app")
			mkdirSync(app, { recursive: true })
			mkdirSync(dir)
			mkdirSync(resources, { recursive: true })
			writeFileSync(join(dir, "held"), "1")
			writeFileSync(join(app, "version"), "old")
			writeFileSync(join(resources, "bark-shell"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
			writeFileSync(join(update, "version"), "new")
			return { folder, app, update, dir }
		}
		const version = (app: string) => readFileSync(join(app, "version"), "utf8")
		const launches = (folder: string) => readFileSync(join(folder, "launches"), "utf8")

		it("opens the new Bark before the old one quits, and always leaves one running", () => {
			const check = compiled("RestartCheck")
			const opener = join(root, "open")
			// In place of /usr/bin/open: says what it was asked, and refuses an app that has a `refuse` file.
			writeFileSync(
				opener,
				[
					"#!/bin/sh",
					'for app in "$@"; do :; done',
					'printf "%s\\n" "$* $(cat "$app/version")" >> "$app/../launches"',
					'[ ! -f "$app/refuse" ]',
				].join("\n"),
				{ mode: 0o755 },
			)
			const real = realpathSync(root)

			// The quit goes ahead: the new app is open while the old Bark (half a second) still quits.
			const taken = staged("taken")
			const started = performance.now()
			execFileSync(check, [taken.app, taken.update, taken.dir, opener, String(quitting()), "go"])
			expect(performance.now() - started).toBeGreaterThan(300)
			expect(launches(taken.folder)).toBe(`-n -g ${join(real, "taken", "Bark.app")} new\n`)
			expect(version(taken.app)).toBe("new")
			expect(existsSync(join(taken.dir, "opening"))).toBe(true)
			expect(existsSync(taken.update)).toBe(false)

			// macOS refuses the new app: the old one is put back, and opened.
			const refused = staged("refused")
			writeFileSync(join(refused.update, "refuse"), "")
			execFileSync(check, [refused.app, refused.update, refused.dir, opener, String(quitting()), "go"])
			const back = join(real, "refused", "Bark.app")
			expect(launches(refused.folder)).toBe(`-n -g ${back} new\n-n ${back} old\n`)
			expect(version(refused.app)).toBe("old")
			expect(version(refused.update)).toBe("new")
			expect(existsSync(refused.dir)).toBe(false)

			// The quit is called off, and this process, the old Bark, stays: all is as it was, to try again.
			const off = staged("off")
			execFileSync(check, [off.app, off.update, off.dir, opener, String(process.pid), "cancel"])
			expect(version(off.app)).toBe("old")
			expect(version(off.update)).toBe("new")
			expect(existsSync(off.dir)).toBe(false)
		}, 60_000)

		// The Dock shows a tile for a moment for each Bark a restart starts: the stand-in, the launcher and the
		// new one. A Bark that joins the Dock while one is there gets a second icon, apart from the one kept there.
		it("shows the new window at once, and joins the Dock only when it has settled", async () => {
			const check = compiled("DockCheck")
			const { BARK_HEADLESS: _, ...env } = process.env
			/** What the new Bark did, in order, and how many seconds after it started. */
			const takeOver = async (name: string, ...how: ReadonlyArray<string>) => {
				const { dir } = staged(name)
				const ran = await promisify(execFile)(check, [dir, ...how], {
					env: { ...env, BARK_HANDOFF: dir },
				})
				const said = ran.stdout
					.trim()
					.split("\n")
					.map((line) => line.split(" "))
				return {
					order: said.map(([what]) => what),
					at: new Map(said.map(([what, at]) => [what, Number(at)])),
				}
			}
			const [plain, full] = await Promise.all([takeOver("dock"), takeOver("dock-full", "full-screen")])
			expect(plain.order).toEqual(["hidden", "shown", "joined"])
			expect(plain.at.get("shown")).toBeLessThan(1)
			expect(plain.at.get("joined")).toBeGreaterThan(1.4)
			// Its Space is made for an app in the Dock, so the stand-in stays up until then.
			expect(full.order).toEqual(["hidden", "joined", "full-screen", "shown"])
			expect(full.at.get("joined")).toBeGreaterThan(1.4)
		}, 60_000)

		// winit closes every window as the app quits, the update's own among them, which crashed the old Bark
		// in the middle of the restart. A window released twice is a message to a zombie.
		it("quits with the update's status on the window", () => {
			const check = compiled("ProgressCheck")
			const ran = spawnSync(check, [staged("status").dir], {
				encoding: "utf8",
				env: { ...process.env, BARK_HEADLESS: "1", NSZombieEnabled: "YES" },
			})
			expect(ran.stderr).not.toContain("deallocated instance")
			expect(ran.stdout.trim()).toBe("closed")
			expect(ran.status).toBe(0)
		}, 60_000)
	})

	// Bark is often installed from a disk image a browser downloaded, which marks every file it holds. An
	// update's zip has no such mark, and with one macOS would ask about the new app, or run it from elsewhere.
	it("patches a quarantined app into one that is not, and leaves a locked one to the zip", async () => {
		const root = mkdtempSync(join(tmpdir(), "bark-update-"))
		const installed = join(root, "old", "Bark.app")
		const released = join(root, "new", "Bark.app")
		const same = join(installed, "Contents", "same")
		try {
			for (const app of [installed, released]) {
				mkdirSync(join(app, "Contents"), { recursive: true })
				writeFileSync(join(app, "Contents", "same"), "the same in both")
				writeFileSync(join(app, "Contents", "path"), app)
			}
			const patch = join(root, "Bark.patch")
			const versions = { from: "1.0.0", to: "1.0.1" }
			writeFileSync(patch, await makePatch({ installed, app: released, ...versions }, zstdFrame))
			for (const path of [installed, same, join(installed, "Contents", "path")])
				execFileSync("/usr/bin/xattr", ["-w", "com.apple.quarantine", "0081;0;Safari;", path])
			const app = join(root, "Bark.app")
			await applyPatch({ installed, patch, app, ...versions })
			expect(execFileSync("/usr/bin/xattr", ["-r", app], { encoding: "utf8" })).not.toContain(
				"quarantine",
			)
			expect(readFileSync(join(app, "Contents", "path"), "utf8")).toBe(released)

			execFileSync("/usr/bin/chflags", ["uchg", same])
			const again = join(root, "again.app")
			await expect(applyPatch({ installed, patch, app: again, ...versions })).rejects.toThrow(
				"locked files",
			)
			expect(existsSync(again)).toBe(false)
		} finally {
			execFileSync("/usr/bin/chflags", ["nouchg", same])
			rmSync(root, { recursive: true, force: true })
		}
	})

	it("opens Bark again when a restart cannot install", reopenOptions, () => {
		const root = mkdtempSync(join(tmpdir(), "bark-update-"))
		const { app, dir, pid } = appWithStandIn(root)
		const reopened = reopen(app)
		try {
			const update = join(root, "Updates", "1", "Bark.app")
			mkdirSync(update, { recursive: true })
			writeFileSync(join(root, "open"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$1/opened"\n', {
				mode: 0o755,
			})
			const ran = spawnSync(
				"/bin/sh",
				["-c", INSTALL_SCRIPT, "bark-update", String(quitting()), update, app, "1", dir, String(pid)],
				{ env: { ...process.env, PATH: `${root}:/usr/bin:/bin` } },
			)
			expect(ran.status).toBe(1)
			expect(readFileSync(join(app, "opened"), "utf8")).toBe(app + "\n")
			expect(readFileSync(join(app, "version"), "utf8")).toBe("old")
			expect(goneSoon(pid)).toBe(true)
		} finally {
			reopened.stdin.end()
			rmSync(root, { recursive: true, force: true })
		}
	})

	it("restarts from the verified bundle in place while an unrelated child is still running", () => {
		const root = mkdtempSync(join(tmpdir(), "bark-update-"))
		const { app, dir, pid } = appWithStandIn(root)
		try {
			const update = join(root, "Updates", "1", "Bark.app")
			mkdirSync(update, { recursive: true })
			writeFileSync(join(update, "version"), "new")
			const verified = statSync(update).ino
			// Substitute open so this exercises the actual relaunch branch without opening a window.
			writeFileSync(join(root, "open"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$2/opened"\n', {
				mode: 0o755,
			})
			const parent = spawnSync("/bin/sh", ["-c", "(sleep 6 & sleep 0.6) >/dev/null 2>&1 & echo $!"], {
				encoding: "utf8",
			})
			const ran = spawnSync(
				"/bin/sh",
				[
					"-c",
					INSTALL_SCRIPT,
					"bark-update",
					parent.stdout.trim(),
					update,
					app,
					"1",
					dir,
					String(pid),
				],
				{ env: { ...process.env, PATH: `${root}:/usr/bin:/bin` }, timeout: 4000 },
			)
			expect(ran.status).toBe(0)
			expect(statSync(app).ino).toBe(verified)
			expect(readFileSync(join(app, "opened"), "utf8")).toBe(`-n\n${app}\n`)
			expect(existsSync(join(dir, "held"))).toBe(true)
			expect(existsSync(join(dir, "opening"))).toBe(true)
		} finally {
			rmSync(root, { recursive: true, force: true })
		}
	})

	it("swaps the app only once Bark and what it started have gone", () => {
		const root = mkdtempSync(join(tmpdir(), "bark-update-"))
		try {
			const app = join(root, "Applications", "Bark.app")
			const update = join(root, "Updates", "1", "Bark.app")
			mkdirSync(app, { recursive: true })
			mkdirSync(update, { recursive: true })
			writeFileSync(join(app, "version"), "old")
			writeFileSync(join(update, "version"), "new")
			// Bark goes first and leaves its window's process to go a moment after, as Rune's does. It is
			// started apart from this process, as the system starts Bark, so nothing here keeps it after it went.
			const started = spawnSync(
				"/bin/sh",
				["-c", "(sleep 1.2 & sleep 0.4) >/dev/null 2>&1 & echo $!"],
				{
					encoding: "utf8",
				},
			)
			const { status, ms } = install(Number(started.stdout.trim()), update, app)
			expect(status).toBe(0)
			expect(ms).toBeGreaterThan(900)
			expect(readFileSync(join(app, "version"), "utf8")).toBe("new")
		} finally {
			rmSync(root, { recursive: true, force: true })
		}
	})

	it("swaps the app while the stand-in shows the old window, and ends it after", () => {
		const root = mkdtempSync(join(tmpdir(), "bark-update-"))
		try {
			const { app, dir, pid } = appWithStandIn(root)
			const update = join(root, "Updates", "1", "Bark.app")
			mkdirSync(update, { recursive: true })
			writeFileSync(join(update, "version"), "new")
			expect(running(pid)).toBe(true)
			const { status } = install(quitting(), update, app, { dir, pid })
			expect(status).toBe(0)
			expect(readFileSync(join(app, "version"), "utf8")).toBe("new")
			// Nothing was to open: the folder goes, and the stand-in, with nothing to stand in for, with it.
			expect(existsSync(dir)).toBe(false)
			expect(goneSoon(pid)).toBe(true)
		} finally {
			rmSync(root, { recursive: true, force: true })
		}
	})

	it("waits briefly for exiting Chromium helpers before swapping with a stand-in", () => {
		const root = mkdtempSync(join(tmpdir(), "bark-update-"))
		const { app, dir, pid } = appWithStandIn(root)
		// A grandchild helper (not a direct child of bark-shell) finishing shutdown just after Bark quits.
		const helper = spawn(
			"/bin/sh",
			[
				"-c",
				"sleep 0.9",
				join(app, "Contents", "Frameworks", "Bark Helper.app", "Contents", "MacOS", "Bark Helper"),
			],
			{ stdio: "ignore" },
		)
		try {
			const update = join(root, "Updates", "1", "Bark.app")
			mkdirSync(update, { recursive: true })
			writeFileSync(join(update, "version"), "new")
			const { status } = install(quitting(), update, app, { dir, pid })
			expect(status).toBe(0)
			expect(readFileSync(join(app, "version"), "utf8")).toBe("new")
		} finally {
			helper.kill()
			rmSync(root, { recursive: true, force: true })
		}
	})

	it("ends the stand-in when the update cannot install", reopenOptions, () => {
		const root = mkdtempSync(join(tmpdir(), "Bark (Beta) [1]-"))
		const { app, dir, pid } = appWithStandIn(root)
		const reopened = reopen(app)
		try {
			const update = join(root, "Updates", "1", "Bark.app")
			mkdirSync(update, { recursive: true })
			writeFileSync(join(update, "version"), "new")
			const { status } = install(quitting(), update, app, { dir, pid })
			expect(status).toBe(1)
			expect(readFileSync(join(app, "version"), "utf8")).toBe("old")
			expect(existsSync(dir)).toBe(false)
			expect(goneSoon(pid)).toBe(true)
		} finally {
			reopened.stdin.end()
			rmSync(root, { recursive: true, force: true })
		}
	})

	it("leaves the app as it is when Bark was opened again from it", reopenOptions, () => {
		const root = mkdtempSync(join(tmpdir(), "bark-update-"))
		const app = join(root, "Applications", "Bark.app")
		const reopened = reopen(app)
		try {
			const update = join(root, "Updates", "1", "Bark.app")
			mkdirSync(app, { recursive: true })
			mkdirSync(update, { recursive: true })
			writeFileSync(join(app, "version"), "old")
			writeFileSync(join(update, "version"), "new")
			// The Bark that quit is gone already.
			const gone = spawnSync("/bin/sh", ["-c", "true & echo $!"], { encoding: "utf8" })
			const { status } = install(Number(gone.stdout.trim()), update, app)
			expect(status).toBe(1)
			expect(readFileSync(join(app, "version"), "utf8")).toBe("old")
			expect(readFileSync(join(update, "version"), "utf8")).toBe("new")
		} finally {
			reopened.stdin.end()
			rmSync(root, { recursive: true, force: true })
		}
	})
})
