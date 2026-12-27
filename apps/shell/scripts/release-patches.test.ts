import { execFileSync, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { Schema } from "effect"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import { applyPatch } from "../src/update-patch.ts"
import { DEFAULT_FEED_URL, offeredUpdate, releasesFeed, UpdateFeed, zipUrlOf } from "../src/updates.ts"
import { publishSteps, runStep, stepOf } from "./release-steps.ts"

const REPO = "Makisuo/bark-releases"
const root = mkdtempSync(join(tmpdir(), "bark-release-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const engine = randomBytes(400_000)
let folder: string
let runs = 0
/** An app of `version` and its zip, in `into`. */
const pack = (into: string, version: string, options: { patches?: boolean; engine?: Uint8Array } = {}) => {
	const app = join(folder, "apps-made", version, "Bark.app")
	mkdirSync(join(app, "Contents", "MacOS"), { recursive: true })
	const key = options.patches === false ? "" : "\t<key>BarkUpdatePatch</key>\n\t<integer>1</integer>\n"
	writeFileSync(join(app, "Contents", "Info.plist"), `<plist><dict>\n${key}</dict></plist>\n`)
	writeFileSync(
		join(app, "Contents", "MacOS", "Bark"),
		Buffer.concat([options.engine ?? engine, Buffer.from(version)]),
		{ mode: 0o755 },
	)
	symlinkSync("MacOS/Bark", join(app, "Contents", "link"))
	mkdirSync(into, { recursive: true })
	execFileSync("zip", ["-qry", join(into, `Bark-${version}-arm64.zip`), "Bark.app"], {
		cwd: join(app, ".."),
	})
	return app
}
/** An older release, where the stand-in for `gh` finds it. */
const older = (version: string, options?: Parameters<typeof pack>[2]) =>
	pack(join(folder, "releases", `v${version}`), version, options)
/** What GitHub lists, whether or not its files are there. */
const listed = (...versions: ReadonlyArray<string>) =>
	writeFileSync(
		join(folder, "releases", "list.json"),
		JSON.stringify(versions.map((each) => ({ tag_name: `v${each}`, draft: false, prerelease: true }))),
	)

const environment = () => ({
	VERSION: "0.3.1",
	TAG: "v0.3.1",
	RELEASES_REPO: REPO,
	RUNNER_TEMP: join(folder, "temp"),
	TMPDIR: join(folder, "temp"),
	PATH: `${join(folder, "bin")}:${process.env.PATH}`,
})
beforeEach(() => {
	folder = join(root, String(++runs))
	for (const each of ["release", "releases", "bin", "temp"])
		mkdirSync(join(folder, each), { recursive: true })
	// The step names the script from the checkout it runs in.
	symlinkSync(join(import.meta.dirname, "../.."), join(folder, "apps"))
	// GitHub, for the two things the script asks of it. It never answers for a version that `hangs`.
	writeFileSync(
		join(folder, "bin", "gh"),
		`#!/bin/bash
set -e
cd "$(dirname "$0")/../releases"
if [ "$1" = api ]; then exec cat list.json; fi
[ "$1 $2 $4 $5 $6 $8" = "release download -R ${REPO} -p -D" ]
if [ -e "$3/hangs" ]; then exec sleep 600; fi
exec cp "$3/$7" "$9"
`,
		{ mode: 0o755 },
	)
	pack(join(folder, "release"), "0.3.1")
	writeFileSync(join(folder, "release", "Bark-0.3.1-arm64.dmg"), "the installer")
	const feed = releasesFeed("0.3.1", zipUrlOf(REPO, "0.3.1"), new Date("2026-12-25T10:00:00Z"), "")
	writeFileSync(join(folder, "release", "RELEASES.json"), JSON.stringify(feed))
})

const make = stepOf("patches", "Make the patches")
const made = () => readdirSync(join(folder, "update-patches")).sort()
/** What a Bark at `version` is offered once Publish has gone over the release. */
const publishedFor = (version: string) => {
	publishSteps(folder, environment())
	const json = readFileSync(join(folder, "release", "RELEASES.json"), "utf8")
	const feed = Schema.decodeSync(Schema.fromJsonString(UpdateFeed))(json)
	return offeredUpdate(feed, version, DEFAULT_FEED_URL)
}

describe("the Patches job", { timeout: 60_000 }, () => {
	it("makes a patch from each release that takes one, which Publish offers to it", async () => {
		const installed = older("0.3.0")
		older("0.2.9", { patches: false })
		listed("0.3.1", "0.3.0", "0.2.9", "0.2.8")
		const said = runStep(make, folder, environment())
		expect(said).toContain("0.2.9 takes no patches")
		expect(said).toContain("::warning title=No patch from 0.2.8::")
		const name = "Bark-0.3.1-from-0.3.0-arm64.patch"
		expect(made()).toEqual([name])
		const offered = publishedFor("0.3.0")
		expect(offered?.patch?.url).toBe(`https://github.com/${REPO}/releases/download/v0.3.1/${name}`)
		expect(publishedFor("0.2.9")).toEqual({ version: "0.3.1", url: zipUrlOf(REPO, "0.3.1") })
		const app = join(folder, "Bark.app")
		const patch = join(folder, "release", name)
		await applyPatch({ installed, patch, app, from: "0.3.0", to: "0.3.1" })
		execFileSync("diff", ["-r", app, join(folder, "apps-made", "0.3.1", "Bark.app")])
	})

	it("leaves out a patch that saves too little, and the release has none", () => {
		older("0.3.0", { engine: randomBytes(400_000) })
		listed("0.3.0")
		expect(runStep(make, folder, environment())).toContain("too close to the zip's")
		expect(made()).toEqual([])
		expect(publishedFor("0.3.0")).toEqual({ version: "0.3.1", url: zipUrlOf(REPO, "0.3.1") })
	})

	it("leaves the patches it finished, and nothing half done, when it runs out of time", async () => {
		older("0.3.0")
		older("0.2.9")
		writeFileSync(join(folder, "releases", "v0.2.9", "hangs"), "")
		listed("0.3.0", "0.2.9")
		const job = spawn("bash", ["-e", "-c", make], {
			cwd: folder,
			env: { ...process.env, ...environment() },
			detached: true,
			stdio: "ignore",
		})
		const ended = new Promise((resolve) => job.on("close", resolve))
		const name = "Bark-0.3.1-from-0.3.0-arm64.patch"
		while (job.exitCode === null && !existsSync(join(folder, "update-patches", name))) await sleep(20)
		// It still waits for the other one.
		expect(job.exitCode).toBeNull()
		// The step's whole process group, as GitHub ends it.
		if (job.pid !== undefined) process.kill(-job.pid, "SIGKILL")
		await ended
		expect(made()).toEqual([name])
		expect(publishedFor("0.3.0")?.patch?.from).toBe("0.3.0")
		expect(publishedFor("0.2.9")?.patch).toBeUndefined()
	})
})
