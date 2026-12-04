/**
 * As in Chrome and Arc, a tab that has to load its page again (woken from sleep, or after a relaunch)
 * shows what it last looked like until the page draws: a JPEG taken when it was last on screen. Each
 * profile keeps them in its `snapshots` directory, one per address, named for the address's hash. The UI
 * loads one at a short `bark-snapshot:` URL, with a version that changes when it is taken again so the
 * `<img>` never shows an old one. Pure but for the files and the serving, which `browser.ts` does.
 */
import { createHash } from "node:crypto"

export const SNAPSHOT_SCHEME = "bark-snapshot"
export const SNAPSHOT_DIR = "snapshots"
/** Wide enough for a page on a Retina display at the size a window usually is. */
export const SNAPSHOT_MAX_WIDTH = 2400

/** The name of the address's snapshot in its profile's `snapshots` directory. */
export const snapshotName = (url: string) =>
	`${createHash("sha1").update(url).digest("hex").slice(0, 24)}.jpg`

/** Only pages from the web are kept: a blank page or Bark's own has nothing to remember. */
export const keepsSnapshot = (url: string) => url.startsWith("https://") || url.startsWith("http://")

export interface Snapshots {
	/** The URL the UI loads the snapshot of `url` in the profile at `dir` from, or `null` when there is none. */
	readonly url: (dir: string, url: string) => string | null
	/** Says the profile at `dir` has a snapshot of `url` now, a new one when it had one already. */
	readonly taken: (dir: string, url: string) => void
	/** Says the profile at `dir` has these snapshots already, by name, from an earlier launch. */
	readonly found: (dir: string, names: ReadonlyArray<string>) => void
	/** The profile directory and name of the file a `bark-snapshot:` URL stands for. */
	readonly file: (url: string) => { readonly dir: string; readonly name: string } | undefined
}

export const makeSnapshots = (): Snapshots => {
	/** By key (the profile's directory and the file's name), how many times it has been taken. */
	const versions = new Map<string, number>()
	/** By the key in a `bark-snapshot:` URL, the profile and file it is. */
	const files = new Map<string, { readonly dir: string; readonly name: string }>()
	const keyOf = (dir: string, name: string) => {
		const key = createHash("sha1").update(`${dir}\0${name}`).digest("hex").slice(0, 24)
		files.set(key, { dir, name })
		return key
	}
	return {
		url: (dir, url) => {
			if (!keepsSnapshot(url)) return null
			const name = snapshotName(url)
			const version = versions.get(`${dir}\0${name}`)
			return version === undefined ? null : `${SNAPSHOT_SCHEME}://${keyOf(dir, name)}/${version}`
		},
		taken: (dir, url) => {
			const key = `${dir}\0${snapshotName(url)}`
			versions.set(key, (versions.get(key) ?? 0) + 1)
		},
		found: (dir, names) => {
			for (const name of names) if (name.endsWith(".jpg")) versions.set(`${dir}\0${name}`, 0)
		},
		file: (url) => files.get(url.slice(`${SNAPSHOT_SCHEME}://`.length).split("/")[0] ?? ""),
	}
}

/** The snapshots in a profile's directory that none of its tabs' addresses (`kept`) still needs. */
export const unusedSnapshots = (names: ReadonlyArray<string>, kept: ReadonlyArray<string>) => {
	const needed = new Set(kept.filter(keepsSnapshot).map(snapshotName))
	return names.filter((name) => !needed.has(name))
}
