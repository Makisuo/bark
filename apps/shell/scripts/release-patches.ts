/**
 * The patches a release offers beside its zip (docs/updates.md, "Patches"), for the Release workflow:
 *
 *   bun apps/shell/scripts/release-patches.ts <version> <repo> <zip> <folder> [--from 0.3.0,0.3.1]
 *
 * <zip> is the release's. <folder> gets a patch from each of the last few releases on <repo>
 * (`patchSources`) whose Bark can take one. Each patch is applied here first, with the code that will apply
 * it on a Mac, and must give the released app. One that fails, or is not much smaller than the zip, is left
 * out. A patch is there as soon as it is done, and only then, so a run that is stopped leaves those it
 * finished. `--from` names the versions instead, whatever they can take, to try it.
 *
 * Runs on Linux or a Mac, and needs `gh`, `unzip` and `zstd` (whose patches are smaller than Bun's).
 */
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Schema } from "effect"
import { applyPatch, makePatch } from "../src/update-patch.ts"
import { patchNameOf, patchSources, PublishedReleases, worthPatching, zipNameOf } from "../src/updates.ts"

const [version, repo, zip, folder, flag, named] = process.argv.slice(2)
if (version === undefined || repo === undefined || zip === undefined || folder === undefined) {
	console.error("usage: release-patches.ts <version> <repo> <zip> <folder> [--from <version>,…]")
	process.exit(1)
}

/** Runs a tool to its end and gives what it printed, or throws what it complained of. */
const run = async (...command: ReadonlyArray<string>) => {
	const child = Bun.spawn([...command], { stdout: "pipe", stderr: "pipe" })
	const [printed, complaint, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	])
	if (code !== 0) throw new Error(`${command[0]} failed: ${complaint.trim()}`)
	return printed
}

const work = mkdtempSync(join(tmpdir(), "bark-patches-"))
process.on("exit", () => rmSync(work, { recursive: true, force: true }))

/** Unpacks an app's zip as `ditto` does, but for the attributes `ditto` keeps apart, which Bark has none of. */
const unzip = async (zip: string, name: string) => {
	const into = join(work, name)
	await run("unzip", "-q", zip, "-d", into)
	return join(into, "Bark.app")
}

let frames = 0
const compress = async (file: string, dictionary: string | undefined) => {
	const out = join(work, `${++frames}.zst`)
	const patchFrom = dictionary === undefined ? [] : [`--patch-from=${dictionary}`]
	await run("zstd", "-q", "-19", "--long=30", ...patchFrom, file, "-o", out)
	const frame = readFileSync(out)
	rmSync(out)
	return frame
}

const zipSize = Bun.file(zip).size
const app = await unzip(zip, version)
mkdirSync(folder, { recursive: true })

/** Makes the patch from `from`, and puts it in the folder if it is any use. */
const offer = async (from: string) => {
	await run("gh", "release", "download", `v${from}`, "-R", repo, "-p", zipNameOf(from), "-D", work)
	const installed = await unzip(join(work, zipNameOf(from)), from)
	rmSync(join(work, zipNameOf(from)))
	const plist = readFileSync(join(installed, "Contents", "Info.plist"), "utf8")
	if (named === undefined && !/<key>BarkUpdatePatch<\/key>\s*<integer>1<\/integer>/.test(plist)) {
		console.log(`${from} takes no patches`)
		return
	}
	const versions = { from, to: version }
	const bytes = await makePatch({ installed, app, ...versions }, compress)
	if (!worthPatching(bytes.length, zipSize)) {
		console.log(`The patch from ${from} is ${bytes.length} bytes, too close to the zip's ${zipSize}`)
		return
	}
	const name = patchNameOf(from, version)
	const file = join(work, name)
	writeFileSync(file, bytes)
	const patched = join(work, `patched-${from}.app`)
	await applyPatch({ installed, patch: file, app: patched, ...versions })
	await run("diff", "-r", "--no-dereference", app, patched)
	rmSync(patched, { recursive: true, force: true })
	rmSync(installed, { recursive: true, force: true })
	writeFileSync(join(folder, `${name}.part`), bytes)
	renameSync(join(folder, `${name}.part`), join(folder, name))
	console.log(`The patch from ${from} is ${bytes.length} bytes, the zip ${zipSize}`)
}

const sources =
	flag === "--from" && named !== undefined
		? named.split(",")
		: patchSources(
				Schema.decodeSync(Schema.fromJsonString(PublishedReleases))(
					await run("gh", "api", `repos/${repo}/releases?per_page=30`),
				),
				version,
			)
// Side by side: `zstd` takes one core for minutes when Chromium is new.
await Promise.all(
	sources.map((from) =>
		offer(from).catch((error) => console.log(`::warning title=No patch from ${from}::${String(error)}`)),
	),
)
