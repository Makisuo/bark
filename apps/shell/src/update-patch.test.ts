import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs"
import { randomBytes } from "node:crypto"
import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { zstdFrame } from "./fixtures/zstd-frame.ts"
import { applyPatch, makePatch } from "./update-patch.ts"

const root = mkdtempSync(join(tmpdir(), "bark-patch-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const installed = join(root, "installed", "Bark.app")
const released = join(root, "released", "Bark.app")
const engine = randomBytes(3_000_000)
let patch: Uint8Array

beforeAll(async () => {
	for (const app of [installed, released]) {
		mkdirSync(join(app, "Contents", "MacOS"), { recursive: true })
		mkdirSync(join(app, "Contents", "Resources"))
		writeFileSync(join(app, "Contents", "Resources", "same"), "the same in both")
		symlinkSync("MacOS/Bark", join(app, "Contents", "link"))
	}
	writeFileSync(join(installed, "Contents", "MacOS", "Bark"), engine)
	writeFileSync(join(installed, "Contents", "gone"), "only in the old one")
	writeFileSync(
		join(released, "Contents", "MacOS", "Bark"),
		Buffer.concat([engine.subarray(0, 1_000_000), Buffer.from("new code"), engine.subarray(1_000_000)]),
	)
	chmodSync(join(released, "Contents", "MacOS", "Bark"), 0o755)
	writeFileSync(join(released, "Contents", "Resources", "new"), "only in the new one", { mode: 0o444 })
	writeFileSync(join(released, "Contents", "Resources", "empty"), "")
	chmodSync(join(released, "Contents", "Resources"), 0o750)
	patch = await makePatch({ installed, app: released, from: "1.0.0", to: "1.0.1" }, zstdFrame)
})

let runs = 0
/** Applies `bytes` to the installed app, or another, in a folder of its own: gives the new app's path. */
const apply = async (bytes: Uint8Array, options: { installed?: string; to?: string } = {}) => {
	const folder = join(root, `run-${++runs}`)
	mkdirSync(folder)
	const file = join(folder, "Bark.patch")
	const app = join(folder, "Bark.app")
	writeFileSync(file, bytes)
	await applyPatch({ installed, patch: file, app, from: "1.0.0", to: "1.0.1", ...options })
	return app
}

/** The patch with its contents list changed, as one made by someone else could be. */
const relisted = (change: (list: string) => string) => {
	const bytes = Buffer.from(patch)
	const end = 12 + bytes.readUInt32LE(8)
	const list = Buffer.from(change(bytes.subarray(12, end).toString()))
	const length = Buffer.alloc(4)
	length.writeUInt32LE(list.length)
	return Buffer.concat([bytes.subarray(0, 8), length, list, bytes.subarray(end)])
}
/** The patch with one more entry at the end of its list. */
const withEntry = (entry: Readonly<Record<string, string | number>>) =>
	relisted((list) => list.replace(/\]\}$/, `,${JSON.stringify(entry)}]}`))

describe("applyPatch", () => {
	it("makes the released app, file for file, and leaves the installed one alone", async () => {
		const app = await apply(patch)
		const at = (path: string) => join(app, "Contents", path)
		expect(
			readFileSync(at("MacOS/Bark")).equals(readFileSync(join(released, "Contents/MacOS/Bark"))),
		).toBe(true)
		expect(lstatSync(at("MacOS/Bark")).mode & 0o777).toBe(0o755)
		expect(readFileSync(at("Resources/same"), "utf8")).toBe("the same in both")
		expect(readFileSync(at("Resources/new"), "utf8")).toBe("only in the new one")
		expect(lstatSync(at("Resources/new")).mode & 0o777).toBe(0o444)
		expect(readFileSync(at("Resources/empty"), "utf8")).toBe("")
		expect(lstatSync(at("Resources")).mode & 0o777).toBe(0o750)
		expect(readlinkSync(at("link"))).toBe("MacOS/Bark")
		expect(existsSync(at("gone"))).toBe(false)
		expect(readFileSync(join(installed, "Contents/MacOS/Bark")).equals(engine)).toBe(true)
		// The three megabytes both have are not in the patch.
		expect(patch.length).toBeLessThan(10_000)
	})

	it("refuses an installed app that is not the one the patch was made from", async () => {
		const other = join(root, "other", "Bark.app")
		execFileSync("cp", ["-R", join(root, "installed"), join(root, "other")])
		writeFileSync(join(other, "Contents/Resources/same"), "the same, altered")
		await expect(apply(patch, { installed: other })).rejects.toThrow(/Resources\/same/)
		rmSync(join(other, "Contents/Resources/same"))
		await expect(apply(patch, { installed: other })).rejects.toThrow(/same/)
		writeFileSync(join(other, "Contents/Resources/same"), "the same in both")
		writeFileSync(
			join(other, "Contents/MacOS/Bark"),
			engine.map((byte) => byte ^ 1),
		)
		await expect(apply(patch, { installed: other })).rejects.toThrow()
	})

	it("refuses a patch to or from another version", async () => {
		await expect(apply(patch, { to: "1.0.2" })).rejects.toThrow("not 1.0.0 to 1.0.2")
	})

	it("refuses a patch that is cut off, too long, damaged or no patch", async () => {
		await expect(apply(patch.subarray(0, 5))).rejects.toThrow("cut off")
		await expect(apply(patch.subarray(0, patch.length - 1))).rejects.toThrow("not as long")
		await expect(apply(Buffer.concat([patch, Buffer.from("more")]))).rejects.toThrow("not as long")
		await expect(apply(Buffer.from("PK\x03\x04 is a zip, not a patch"))).rejects.toThrow("no patch")
		const damaged = Buffer.from(patch)
		const last = damaged.length - 20
		damaged[last] = (damaged[last] ?? 0) ^ 0xff
		await expect(apply(damaged)).rejects.toThrow()
	})

	it("writes nothing outside the app being built", async () => {
		const outside = join(root, "outside")
		const file = { _tag: "File", mode: 0o644, size: 0, sha256: "" }
		for (const path of [
			"../outside",
			outside,
			"Contents/../../outside",
			"Contents//outside",
			"./outside",
			"",
			// Through a link: the folder must be one the patch makes.
			"Contents/link/outside",
			"Contents/link",
		])
			await expect(apply(withEntry({ ...file, path }))).rejects.toThrow("a path it may not")
		for (const target of ["/etc", "../../outside", "..//../..", ""])
			await expect(apply(withEntry({ _tag: "Link", path: "Contents/out", target }))).rejects.toThrow(
				"out of the app",
			)
		expect(existsSync(outside)).toBe(false)
	})

	it("refuses a link that leaves the app through another", async () => {
		const up = relisted((list) =>
			list.replace(
				/\]\}$/,
				`,${[
					{ _tag: "Link", path: "Contents/MacOS/up", target: "../.." },
					{ _tag: "Link", path: "Contents/MacOS/out", target: "up/../Bark.patch" },
				]
					.map((entry) => JSON.stringify(entry))
					.join(",")}]}`,
			),
		)
		await expect(apply(up)).rejects.toThrow("points outside the app")
	})

	it("refuses folders that could not be removed again", async () => {
		const folder = { _tag: "Directory", path: "Contents/locked", mode: 0o500 }
		await expect(apply(withEntry(folder))).rejects.toThrow("locks")
		await expect(apply(relisted((list) => list.replace(/"mode":\d+/, '"mode":0')))).rejects.toThrow(
			"locks",
		)
	})

	it("bounds what a patch may ask for", async () => {
		const file = { _tag: "File", path: "Contents/big", sha256: "" }
		await expect(apply(withEntry({ ...file, mode: 0o644, size: 500 * 1024 * 1024 }))).rejects.toThrow()
		await expect(apply(withEntry({ ...file, mode: 0o4755, size: 0 }))).rejects.toThrow()
		// A frame that unpacks to more than its file's size stops there.
		const small = relisted((list) => list.replace(/"size":3000008/, '"size":1000'))
		await expect(apply(small)).rejects.toThrow("more than it says")
	})
})
