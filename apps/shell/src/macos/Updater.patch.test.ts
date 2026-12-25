/**
 * The updater itself (`MacUpdater`), from a feed on this machine to an update that is ready: the installed
 * app, the downloads and the patching are real. Only Apple's tools are stood in for, so it runs anywhere:
 * `codesign` takes an app with no `unsigned` file in it, and an app's `Info.plist` is its version alone.
 */
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Desktop, type DesktopDefinition, type SystemMemory } from "@bark/engine/desktop"
import { Effect, Layer, Logger, Schedule } from "effect"
import { FetchHttpClient } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { TestClock } from "effect/testing"
import { execFileSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import { zstdFrame } from "../fixtures/zstd-frame.ts"
import { makePatch } from "../update-patch.ts"
import { Updater } from "../updater.ts"
import type { PatchOffer } from "../updates.ts"

const root = realpathSync(mkdtempSync(join(tmpdir(), "bark-updater-")))
// The updater downloads into the home folder's caches: this test's own, set before it is loaded.
vi.stubEnv("HOME", join(root, "home"))
const { MacUpdater } = await import("./Updater.ts")
const updates = join(root, "home/Library/Caches/dev.bark.browser/Updates")

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const engine = randomBytes(2_000_000)
/** An app whose engine is the same as every other's but for its version, as Chromium's is between releases. */
const makeApp = (folder: string, version: string) => {
	const app = join(root, folder, "Bark.app")
	mkdirSync(join(app, "Contents", "Resources"), { recursive: true })
	writeFileSync(join(app, "Contents", "Info.plist"), version)
	writeFileSync(join(app, "Contents", "Resources", "same"), "the same in both")
	writeFileSync(join(app, "Contents", "engine"), Buffer.concat([engine, Buffer.from(version)]))
	return app
}
const released = makeApp("released", "1.0.1")
const zip = join(root, "Bark.zip")
// `tar` in place of `ditto`, below.
execFileSync("tar", ["-cf", zip, "-C", join(root, "released"), "Bark.app"])
const good = await makePatch(
	{ installed: makeApp("one", "1.0.0"), app: released, from: "1.0.0", to: "1.0.1" },
	zstdFrame,
)
const unsignedApp = makeApp("unsigned", "1.0.1")
writeFileSync(join(unsignedApp, "Contents", "unsigned"), "")
const unsigned = await makePatch(
	{ installed: join(root, "one", "Bark.app"), app: unsignedApp, from: "1.0.0", to: "1.0.1" },
	zstdFrame,
)

/** What the server gives for the patch, and how much of it before it drops the connection, or goes quiet. */
interface Served {
	readonly bytes: Uint8Array
	readonly cut?: number
	readonly quiet?: boolean
}
let served: Served
let zipThere: boolean
/** Whether the updater let go of a server that went quiet. */
let hungUp: boolean
/** Where a patching process that never ends writes its id, for one that should not. */
let endless: string | undefined
/** The feed's, which may be anything. */
type Patches = ReadonlyArray<Partial<PatchOffer>> | string | undefined
let patches: Patches
/** What the updater logged: why it took the zip. */
let logged: string
let requests: Array<string>
const server = createServer((request, response) => {
	const path = request.url ?? ""
	requests.push(path)
	if (path === "/RELEASES.json") {
		const updateTo = { version: "1.0.1", url: `${origin}/Bark.zip` }
		response.end(
			JSON.stringify({ currentRelease: "1.0.1", releases: [{ version: "1.0.1", updateTo, patches }] }),
		)
	} else if (path === "/Bark.patch") {
		const { bytes, cut, quiet = false } = served
		if (quiet) response.on("close", () => (hungUp = true))
		// Not even an answer.
		if (quiet && cut === undefined) return
		response.setHeader("content-length", bytes.length)
		if (cut === undefined) response.end(bytes)
		else response.write(bytes.subarray(0, cut), () => quiet || response.destroy())
	} else if (path === "/Bark.zip" && zipThere) response.end(readFileSync(zip))
	else response.writeHead(404).end()
})
await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening))
// SAFETY: a server listening on a port has an address with one.
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
vi.stubEnv("BARK_UPDATE_URL", `${origin}/RELEASES.json`)
afterAll(() => {
	vi.unstubAllEnvs()
	server.close()
	rmSync(root, { recursive: true, force: true })
})

const offer = (bytes: Uint8Array, from = "1.0.0") => ({
	from,
	url: `${origin}/Bark.patch`,
	size: bytes.length,
	sha256: sha256(bytes),
})

const shell = (script: string, ...args: ReadonlyArray<string>) =>
	ChildProcess.make("/bin/sh", ["-c", script, "sh", ...args])
/** Runs what the updater starts, with a stand-in for each of Apple's tools and for the compiled shell. */
const standIns = Layer.effect(
	ChildProcessSpawner.ChildProcessSpawner,
	Effect.gen(function* () {
		const real = yield* ChildProcessSpawner.ChildProcessSpawner
		return ChildProcessSpawner.make((asked) => {
			if (asked._tag !== "StandardCommand") return real.spawn(asked)
			const args = asked.args.map(String)
			const last = args.at(-1) ?? ""
			if (asked.command === "/usr/bin/codesign")
				return real.spawn(
					args[0] === "-d"
						? shell(`echo 'designated => identifier "dev.bark.browser"'`)
						: shell('[ ! -e "$1/Contents/unsigned" ]', last),
				)
			if (asked.command === "/usr/bin/ditto")
				return real.spawn(shell('mkdir -p "$2" && tar -xf "$1" -C "$2"', args[2] ?? "", last))
			if (asked.command === "/usr/bin/plutil")
				return real.spawn(
					args[1] === "CFBundleShortVersionString" ? shell('cat "$1"', last) : shell("exit 1"),
				)
			if (endless !== undefined)
				return real.spawn(shell('echo $$ > "$1.new" && mv "$1.new" "$1" && exec sleep 600', endless))
			// The shell starts itself to patch; here it is Node, given what `macos/main.ts` does then.
			const patching = `import { applyPatchCommand } from ${JSON.stringify(join(import.meta.dirname, "../update-patch.ts"))}
await applyPatchCommand(process.argv.slice(2))`
			return real.spawn(
				ChildProcess.make(process.execPath, ["--input-type=module", "-e", patching, "--", ...args]),
			)
		})
	}),
).pipe(Layer.provide(NodeServices.layer))

const live = <A, E, R>(effect: Effect.Effect<A, E, R>) => TestClock.withLive(effect)
/**
 * Checks for updates as the person does, `checks` times, in a Bark at `version`: how the last one ended. The
 * time stands still, but for what `meanwhile` does with it.
 */
const update = (
	options: {
		version?: string
		memory?: SystemMemory
		checks?: number
		meanwhile?: Effect.Effect<void>
	} = {},
) => {
	const { version = "1.0.0", memory, checks = 1, meanwhile = Effect.void } = options
	const app = join(root, "Applications", "Bark.app")
	// SAFETY: all of the desktop the updater asks for here; anything else it asked would fail the test.
	const desktop = Layer.succeed(Desktop, {
		isPackaged: true,
		version,
		resourcesPath: join(app, "Contents", "Resources"),
		memory: () => memory,
		willQuit: () => {},
		asking: () => {},
	} as Partial<DesktopDefinition> as DesktopDefinition)
	return Effect.gen(function* () {
		const updater = yield* Updater
		for (let check = 0; check < checks; check++) {
			updater.check()
			yield* meanwhile
			yield* Effect.sync(() => updater.state().status._tag).pipe(
				Effect.repeat({
					schedule: Schedule.spaced("10 millis"),
					until: (tag) => tag === "Ready" || tag === "Failed" || tag === "UpToDate",
				}),
				live,
			)
		}
		return updater.state().status
	}).pipe(
		Effect.provide(
			MacUpdater.pipe(
				Layer.provide([desktop, standIns, FetchHttpClient.layer]),
				Layer.provide(NodeServices.layer),
				Layer.provideMerge(
					Logger.layer([Logger.make(({ message }) => void (logged += String(message)))]),
				),
				Layer.provideMerge(TestClock.layer()),
			),
		),
		Effect.scoped,
		Effect.runPromise,
	)
}

/** Every file in a folder, with what is in it. */
const filesIn = (folder: string) =>
	readdirSync(folder, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name))
		.sort()
		.map((file) => [relative(folder, file), sha256(readFileSync(file))])

/** The update is ready, is the released app, and nothing else is left beside it. */
const expectReleased = (status: Awaited<ReturnType<typeof update>>) => {
	expect(status).toEqual({ _tag: "Ready", version: "1.0.1" })
	expect(readdirSync(updates)).toEqual(["Bark-1.0.1"])
	const app = join(updates, "Bark-1.0.1", "Bark.app")
	expect(filesIn(app)).toEqual(filesIn(released))
}
const downloads = () => requests.filter((path) => path !== "/RELEASES.json")

beforeEach(() => {
	rmSync(join(root, "Applications"), { recursive: true, force: true })
	makeApp("Applications", "1.0.0")
	requests = []
	logged = ""
	served = { bytes: good }
	hungUp = false
	endless = undefined
	zipThere = true
	patches = [offer(good)]
})

describe("an update with a patch", () => {
	it("downloads the patch alone, and leaves the installed app as it is", async () => {
		expectReleased(await update())
		expect(downloads()).toEqual(["/Bark.patch"])
		expect(filesIn(join(root, "Applications"))).toEqual(filesIn(join(root, "one")))
		expect(logged).toBe("")
	})

	it("takes the zip, as ever, when the feed has no patch for this version", async () => {
		for (const none of [undefined, [], [offer(good, "0.9.9")], "nonsense", [{ from: "1.0.0" }]]) {
			requests = []
			patches = none
			expectReleased(await update())
			expect(downloads()).toEqual(["/Bark.zip"])
		}
	})

	it("takes the zip with too little memory to patch", async () => {
		expectReleased(await update({ memory: { total: 8e9, available: 5e8 } }))
		expect(downloads()).toEqual(["/Bark.zip"])
		expect(logged).toContain("not enough memory")
	})
})

/** Waits, in real time, for something outside the updater. */
const until = (there: () => boolean) =>
	live(Effect.sync(there).pipe(Effect.repeat({ schedule: Schedule.spaced("5 millis"), until: Boolean })))
/** Lets a second go by, again and again, until the zip is asked for: how many that took. */
const secondsToZip = Effect.gen(function* () {
	let seconds = 0
	while (!requests.includes("/Bark.zip") && seconds < 600) {
		yield* TestClock.adjust("1 second")
		seconds += 1
		yield* live(Effect.sleep("5 millis"))
	}
	return seconds
})

describe("a patch that takes too long", () => {
	it("takes the zip when the download goes quiet for 30 seconds, and hangs up", async () => {
		const partly = join(updates, "Bark.patch")
		for (const [cut, started] of [
			[200, () => existsSync(partly) && statSync(partly).size === 200],
			[undefined, () => requests.includes("/Bark.patch")],
		] as const) {
			requests = []
			hungUp = false
			served = { bytes: good, quiet: true, ...(cut !== undefined && { cut }) }
			let seconds = 0
			const meanwhile = Effect.gen(function* () {
				yield* until(started)
				seconds = yield* secondsToZip
				yield* until(() => hungUp)
			})
			expectReleased(await update({ meanwhile }))
			expect(downloads()).toEqual(["/Bark.patch", "/Bark.zip"])
			expect(seconds).toBeGreaterThanOrEqual(30)
			// A busy machine may take a few of these seconds to start waiting, or to ask for the zip.
			expect(seconds).toBeLessThan(90)
		}
	})

	it("takes the zip when patching takes two minutes, and ends it", async () => {
		const file = join(root, "patching")
		endless = file
		let seconds = 0
		const meanwhile = Effect.gen(function* () {
			yield* until(() => existsSync(file))
			seconds = yield* secondsToZip
		})
		expectReleased(await update({ meanwhile }))
		expect(downloads()).toEqual(["/Bark.patch", "/Bark.zip"])
		expect(seconds).toBeGreaterThanOrEqual(120)
		expect(seconds).toBeLessThan(180)
		const patching = Number(readFileSync(file, "utf8"))
		expect(patching).toBeGreaterThan(0)
		expect(() => process.kill(patching, 0)).toThrow("ESRCH")
	})
})

describe("a patch that does not work out", () => {
	it("takes the zip when the connection drops part way", async () => {
		served = { bytes: good, cut: 200 }
		expectReleased(await update())
		expect(downloads()).toEqual(["/Bark.patch", "/Bark.zip"])
	})

	it("takes the zip when what arrives is not what the feed promised", async () => {
		const corrupt = Buffer.from(good)
		corrupt[corrupt.length - 9] = (corrupt[corrupt.length - 9] ?? 0) ^ 0xff
		for (const bytes of [corrupt, Buffer.concat([good, Buffer.from("more")])]) {
			requests = []
			served = { bytes }
			expectReleased(await update())
			expect(downloads()).toEqual(["/Bark.patch", "/Bark.zip"])
		}
		expect(logged).toContain("did not arrive whole")
	})

	it("takes the zip when the feed itself promises a broken patch", async () => {
		const broken = Buffer.from("BARKPCH1 and then nothing that makes sense")
		served = { bytes: broken }
		patches = [offer(broken)]
		expectReleased(await update())
		expect(downloads()).toEqual(["/Bark.patch", "/Bark.zip"])
		expect(logged).toContain("The patch could not be applied: PatchInvalid")
	})

	it("takes the zip when an installed file was altered, or is gone", async () => {
		const same = join(root, "Applications/Bark.app/Contents/Resources/same")
		writeFileSync(same, "the same in b0th")
		expectReleased(await update())
		expect(downloads()).toEqual(["/Bark.patch", "/Bark.zip"])
		rmSync(same)
		requests = []
		expectReleased(await update())
		expect(downloads()).toEqual(["/Bark.patch", "/Bark.zip"])
		expect(logged).toContain(
			"The patch could not be applied: PatchInvalid: Contents/Resources/same is not what the patch lists",
		)
	})

	it("takes the zip when the patched app is not signed by Bark's developer", async () => {
		served = { bytes: unsigned }
		patches = [offer(unsigned)]
		expectReleased(await update())
		expect(downloads()).toEqual(["/Bark.patch", "/Bark.zip"])
		expect(logged).toContain("not signed by Bark's developer")
	})

	it("fails as it does today when the zip cannot be had either, and tries that patch no more", async () => {
		served = { bytes: good, cut: 200 }
		zipThere = false
		const status = await update({ checks: 2 })
		expect(status._tag).toBe("Failed")
		expect(downloads()).toEqual(["/Bark.patch", "/Bark.zip", "/Bark.zip"])
		expect(existsSync(join(updates, "Bark-1.0.1"))).toBe(false)
	})
})
