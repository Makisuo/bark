import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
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
import { Schema } from "effect"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { DEFAULT_FEED_URL, offeredUpdate, releasesFeed, UpdateFeed, zipUrlOf } from "../src/updates.ts"

const REPO = "Makisuo/bark-releases"

/** What the Release workflow's Publish job runs to put the patches in a release, as it is. */
const step = () => {
	// Run below, not asserted on.
	// oxlint-disable-next-line test-slop/no-source-text-assertions
	const workflow = readFileSync(
		join(import.meta.dirname, "../../../.github/workflows/release.yaml"),
		"utf8",
	)
	const found = /- name: Name the patches in the feed\n[\s\S]*?run: \|\n((?: {18}.*\n|\n)+)/.exec(workflow)
	if (found?.[1] === undefined) throw new Error("release.yaml has no step where this test looks")
	return found[1].replaceAll(/^ {18}/gm, "")
}

let folder: string
const release = () => join(folder, "release")
const patches = () => join(folder, "update-patches")
const feed = releasesFeed(
	"0.3.1",
	zipUrlOf(REPO, "0.3.1"),
	new Date("2026-12-25T10:00:00Z"),
	'- Faster "tabs"',
)

beforeEach(() => {
	folder = mkdtempSync(join(tmpdir(), "bark-publish-"))
	for (const each of [release(), patches(), join(folder, "temp")]) mkdirSync(each)
	writeFileSync(join(release(), "Bark-0.3.1-arm64.zip"), "z".repeat(1000))
	writeFileSync(join(release(), "Bark-0.3.1-arm64.dmg"), "the installer")
	writeFileSync(join(release(), "RELEASES.json"), JSON.stringify(feed))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const publish = () => {
	const env = { VERSION: "0.3.1", TAG: "v0.3.1", RELEASES_REPO: REPO, RUNNER_TEMP: join(folder, "temp") }
	const ran = spawnSync("bash", ["-e", "-c", step()], {
		cwd: folder,
		env: { ...process.env, ...env },
		encoding: "utf8",
	})
	expect(ran.stderr).toBe("")
	expect(ran.status).toBe(0)
	const json = readFileSync(join(release(), "RELEASES.json"), "utf8")
	return {
		files: readdirSync(release()).sort(),
		feed: Schema.decodeSync(Schema.fromJsonString(Schema.Unknown))(json),
	}
}
const built = ["Bark-0.3.1-arm64.dmg", "Bark-0.3.1-arm64.zip", "RELEASES.json"]

describe("the patches in a release", () => {
	it("are in the feed as Bark reads it, beside all that was there", () => {
		const name = "Bark-0.3.1-from-0.3.0-arm64.patch"
		writeFileSync(join(patches(), name), "a patch")
		const published = publish()
		const patch = {
			from: "0.3.0",
			url: `https://github.com/${REPO}/releases/download/v0.3.1/${name}`,
			size: 7,
			sha256: createHash("sha256").update("a patch").digest("hex"),
		}
		expect(published.files).toEqual([...built, name].sort())
		expect(published.feed).toEqual({
			...feed,
			releases: feed.releases.map((each) => ({ ...each, patches: [patch] })),
		})
		const read = Schema.decodeUnknownSync(UpdateFeed)(published.feed)
		const zip = { version: "0.3.1", url: zipUrlOf(REPO, "0.3.1") }
		expect(offeredUpdate(read, "0.3.0", DEFAULT_FEED_URL)).toEqual({ ...zip, patch })
		expect(offeredUpdate(read, "0.2.9", DEFAULT_FEED_URL)).toEqual(zip)
	})

	it("leave the release as it was when there are none", () => {
		expect(publish()).toEqual({ files: built, feed })
		rmSync(patches(), { recursive: true })
		expect(publish()).toEqual({ files: built, feed })
	})

	it("can be nothing but patches, whatever the job that made them left", () => {
		for (const name of [
			"Bark-0.3.1-arm64.zip",
			"Bark-0.3.1-arm64.dmg",
			"Bark-mac-arm64.dmg",
			"RELEASES.json",
			"SHA256SUMS",
			"Bark-0.3.1-from-0.3.0-arm64.patch.part",
			"Bark-0.3.0-from-0.2.9-arm64.patch",
			'Bark-0.3.1-from-0.3.0","url":"x-arm64.patch',
			"Bark-0.3.1-from-$(touch owned)-arm64.patch",
			"Bark-0.3.1-from--arm64.patch",
		])
			writeFileSync(join(patches(), name), "not the release's")
		// Too large to be of use, empty, a link and a folder.
		writeFileSync(join(patches(), "Bark-0.3.1-from-0.2.8-arm64.patch"), "z".repeat(501))
		writeFileSync(join(patches(), "Bark-0.3.1-from-0.2.7-arm64.patch"), "")
		symlinkSync("/etc/hosts", join(patches(), "Bark-0.3.1-from-0.2.6-arm64.patch"))
		mkdirSync(join(patches(), "Bark-0.3.1-from-0.2.5-arm64.patch"))
		expect(publish()).toEqual({ files: built, feed })
		expect(existsSync(join(folder, "owned"))).toBe(false)
		expect(readFileSync(join(release(), "Bark-0.3.1-arm64.zip"), "utf8")).toBe("z".repeat(1000))
		expect(readFileSync(join(release(), "Bark-0.3.1-arm64.dmg"), "utf8")).toBe("the installer")
	})
})
