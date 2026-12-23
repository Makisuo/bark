import { mkdir, writeFile, rename, rm, mkdtemp } from "node:fs/promises"
import { Predicate, Schema } from "effect"
import { join, resolve } from "node:path"
import { createHash } from "node:crypto"
import { readCrx, readZip } from "../../src/content/crx.ts"
import ranking from "./top100.json"

// All network downloads happen here. The probes only use the verified local files.
const output = resolve(process.argv[2] ?? "dist/extension-lab")
const packages = join(output, "packages")
await mkdir(packages, { recursive: true })
const version = "160.0.8195.82"
const queue = ranking.slice()
if (
	ranking.length !== 100 ||
	new Set(ranking.map((x) => x.id)).size !== 100 ||
	ranking.some((x, i) => x.rank !== i + 1 || !/^[a-p]{32}$/.test(x.id))
)
	throw Error("Invalid ranking")

const decodeManifest = Schema.decodeUnknownSync(
	Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
)

async function fetchPackage(id: string) {
	const url =
		"https://clients2.google.com/service/update2/crx?response=redirect&acceptformat=crx2,crx3" +
		"&prodversion=" +
		version +
		"&x=" +
		encodeURIComponent("id=" + id + "&uc")
	const response = await fetch(url, { signal: AbortSignal.timeout(60000) })
	if (response.status !== 200) throw Error("HTTP " + response.status)
	const bytes = new Uint8Array(await response.arrayBuffer())
	const crx = readCrx(bytes)
	if (crx.id !== id) throw Error("Package ID mismatch")
	const files = readZip(crx.zip)
	const folder = await mkdtemp(join(packages, ".unpack-"))
	try {
		const manifestFile = files.find((f) => f.name === "manifest.json")
		if (!manifestFile) throw Error("Missing manifest")
		// BOUNDARY: Chrome Web Store manifest, as in the production installer.
		const manifest = decodeManifest(new TextDecoder().decode(manifestFile.data))
		if (!Predicate.isString(manifest["version"])) throw Error("Invalid manifest")
		const directories = new Set<string>()
		for (const file of files) {
			if (file.name === "manifest.json" || file.name.startsWith("_metadata/")) continue
			const path = join(folder, file.name)
			const parent = join(path, "..")
			if (!directories.has(parent)) {
				await mkdir(parent, { recursive: true })
				directories.add(parent)
			}
			await writeFile(path, file.data, { flag: "wx" })
		}
		await writeFile(
			join(folder, "manifest.json"),
			JSON.stringify({ ...manifest, key: Buffer.from(crx.publicKey).toString("base64") }),
			{ flag: "wx" },
		)
		const record = {
			id,
			version: manifest["version"],
			sha256: createHash("sha256").update(bytes).digest("hex"),
			bytes: bytes.length,
			downloaded: new Date().toISOString(),
		}
		await rename(folder, join(packages, id))
		return record
	} finally {
		await rm(folder, { recursive: true, force: true })
	}
}
async function worker() {
	for (let entry = queue.shift(); entry; entry = queue.shift()) {
		const { id, rank } = entry
		const path = join(output, id + ".json")
		if ((await Bun.file(path).exists()) && (await Bun.file(join(packages, id, "manifest.json")).exists()))
			continue
		let error = ""
		for (let attempt = 0; attempt < 3; attempt++) {
			try {
				const record = await fetchPackage(id)
				await writeFile(path, JSON.stringify(record))
				console.log(rank, entry.name, record.version)
				error = ""
				break
			} catch (cause) {
				error = String(cause)
				if (attempt < 2) await Bun.sleep(1000 * (attempt + 1))
			}
		}
		if (error) {
			await writeFile(path, JSON.stringify({ id, error }))
			console.error(rank, entry.name, error)
		}
	}
}
await Promise.all(Array.from({ length: 4 }, worker))
