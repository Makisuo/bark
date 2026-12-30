/** Bark owns package identity, installation and removal. Runtime availability is per page engine. */
import {
	type Download,
	ExtensionInstallFailed,
	type Page,
	type SessionHandlers,
	type ExtensionRuntime,
	type ExtensionPackage,
	type Extensions,
} from "@bark/engine"
import {
	installWarnings,
	manifestIcon,
	manifestName,
	manifestShortcut,
} from "@bark/engine/extension-manifest"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, FileSystem, Option, Queue, Schedule, Semaphore, Stream, type Cause } from "effect"
import { readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { extensionIdOf } from "./crx.ts"
import { updateService, type StorePackage, webStore, type WebStore } from "./web-store.ts"

// The internal tab helper lived alongside user packages in earlier profiles.
const internal = "mphnednlfgfjienimfdonhkgjdfemfkf"
const packageId = (id: string) => /^[a-p]{32}$/.test(id) && id !== internal
const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * The extension the Web Store's "Add to Chrome" button asked for, when `download` is Chrome's installer
 * fetching it, or `undefined` for any other download.
 *
 * Chrome's installer (`WebstoreInstaller`) downloads the package from the update service through the
 * download manager, from the store's tab, and installs the file once it is whole. CEF hands that download to
 * Bark as any other, and Chrome's own install would keep the extension out of Bark's catalog, so Bark
 * cancels it and installs the extension itself. Only a download the engine says Chrome's installer asked for
 * counts (`installer`), never one a page started: the tab's address alone proves nothing, as another site can
 * start one and send its tab to the store before it is heard of. A link to the update service downloads a
 * `.crx` file, as it does in Chrome.
 *
 * The installer fetches an extension's shared modules (`import` in its manifest) before the extension, each
 * by its own id. The page names the extension the person asked for, so that is the one installed; on a store
 * page that names none, it is the one Chrome's installer was asked for, which is what Chrome would have
 * installed. The page is the tab's as the download starts: one that left the store meanwhile downloads a
 * file. Either way Bark asks first, with what the signed package asks for (`approveInstall`).
 */
export const webStoreInstallOf = (download: {
	readonly originalUrl: Download["originalUrl"]
	readonly installer: Download["installer"]
	readonly page: Pick<Page, "url" | "isDestroyed"> | undefined
}) => {
	if (!download.installer) return undefined
	const url = URL.parse(download.originalUrl)
	if (url === null || `${url.origin}${url.pathname}` !== updateService) return undefined
	const requested = new URLSearchParams(url.searchParams.get("x") ?? "").get("id")
	if (requested === null || !packageId(requested)) return undefined
	const page = download.page
	const store = page === undefined || page.isDestroyed() ? null : URL.parse(page.url())
	if (store?.protocol !== "https:" || store.hostname !== "chromewebstore.google.com") return undefined
	// An extension's page is `/detail/<name>/<id>`.
	return /^\/detail\/(?:[^/]+\/)?([a-p]{32})(?:\/|$)/.exec(store.pathname)?.[1] ?? requested
}

// BOUNDARY: a file of the extension's, or `undefined` when it has none there.
const readText = (path: string) => {
	try {
		return readFileSync(path, "utf8")
	} catch {
		return undefined
	}
}

/** The manifest in an extension's folder, as it wrote it, or `undefined` when there is none to read. */
// BOUNDARY: the manifest as the extension wrote it; its readers decode it.
export const manifestIn = (folder: string): unknown => {
	const text = readText(join(folder, "manifest.json"))
	if (text === undefined) return undefined
	try {
		return JSON.parse(text)
	} catch {
		return undefined
	}
}

const SYSTEM = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux"

/** The packages' ids as they were installed, by when each one's folder was made: a folder lists them in any order. */
export const asInstalled = (folders: ReadonlyArray<{ readonly id: string; readonly made: number }>) =>
	folders.toSorted((a, b) => a.made - b.made || a.id.localeCompare(b.id, "en")).map(({ id }) => id)

const shortcutIn = (manifest: unknown) => {
	const shortcut = manifestShortcut(manifest, SYSTEM)
	return shortcut === null ? {} : { shortcut }
}

/**
 * When the installed extensions are first looked for in the store, once Bark is up and its tabs are, and how
 * often after, as Chrome does (`kDefaultUpdateFrequencySeconds`).
 */
export const UPDATE_FIRST = "10 minutes"
export const UPDATE_EVERY = "5 hours"

/** Whether version `a` is after `b`, part by part: `1.10` is after `1.9`, and `1.0` is `1`. */
const isAfter = (a: string, b: string) => {
	const [left, right] = [a.split(".").map(Number), b.split(".").map(Number)]
	for (let at = 0; at < Math.max(left.length, right.length); at++) {
		const difference = (left[at] ?? 0) - (right[at] ?? 0)
		if (difference !== 0) return difference > 0
	}
	return false
}

interface PackageHost {
	readonly folder: string
	readonly borrowed: string | undefined
	readonly preinstall: ReadonlyArray<string>
	readonly approveInstall: SessionHandlers["extensions"]["approveInstall"]
	readonly runFork: (effect: Effect.Effect<void>) => void
	/** Where the packages come from: the Chrome Web Store, but for a test's own. */
	readonly store?: WebStore
}
type Package = ExtensionPackage & {
	readonly name: string
	readonly borrowed: boolean
	readonly shortcut?: string
}

/** A package from the store, as `fetchPackage` read it. */
interface Fetched {
	readonly id: string
	readonly name: string
	readonly version: string
	readonly manifest: Readonly<Record<string, unknown>>
	readonly publicKey: Uint8Array
	readonly entries: StorePackage["entries"]
}

export const extensionPackages = (host: PackageHost, runtimes: ReadonlyArray<ExtensionRuntime>) => {
	const locale = Intl.DateTimeFormat().resolvedOptions().locale
	const installed = new Map<string, Package>()
	const lock = Semaphore.makeUnsafe(1)
	const files = NodeServices.layer
	const store = host.store ?? webStore
	const listeners = new Set<Queue.Queue<void, Cause.Done>>()
	const changes = Stream.callback<void>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => listeners.add(queue)),
			() =>
				Effect.sync(() => {
					listeners.delete(queue)
				}),
		),
	)
	const publish = (removed?: string) =>
		Effect.gen(function* () {
			for (const queue of listeners) Queue.offerUnsafe(queue, undefined)
			yield* Effect.forEach(
				runtimes,
				(runtime) =>
					runtime.reconcile(
						[...installed.values()]
							.filter((p) => !p.borrowed || runtime.borrowed)
							.map(({ id, path, version }) => ({ id, path, version })),
						removed,
					),
				{ discard: true, concurrency: "unbounded" },
			)
		})
	const failed = (id: string) => (cause: unknown) => new ExtensionInstallFailed({ id, cause })
	const scan = (root: string, borrowed: boolean) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			if (!(yield* fs.exists(root))) return
			const base = yield* Effect.try(() => realpathSync(root))
			const folders = yield* Effect.forEach(
				(yield* fs.readDirectory(base)).filter((id) => packageId(id) && !installed.has(id)),
				(id) =>
					fs.stat(join(base, id)).pipe(
						Effect.map(({ birthtime }) => Option.getOrUndefined(birthtime)?.getTime() ?? 0),
						Effect.orElseSucceed(() => 0),
						Effect.map((made) => ({ id, made })),
					),
			)
			for (const id of asInstalled(folders)) {
				const parent = join(base, id)
				const versions = yield* fs.readDirectory(parent).pipe(Effect.orElseSucceed(() => []))
				for (const directory of versions
					.filter((name) => /^\d+(?:\.\d+){0,3}_0$/.test(name))
					.toSorted((a, b) => b.localeCompare(a, "en", { numeric: true }))) {
					const path = join(parent, directory)
					const version = directory.slice(0, -2)
					const found = yield* Effect.try(() => {
						if (
							realpathSync(path) !== path ||
							realpathSync(join(path, "manifest.json")) !== join(path, "manifest.json")
						)
							return undefined
						const manifest = manifestIn(path)
						if (
							!isRecord(manifest) ||
							manifest["version"] !== version ||
							typeof manifest["key"] !== "string" ||
							extensionIdOf(Buffer.from(manifest["key"], "base64")) !== id
						)
							return undefined
						const name =
							manifestName(manifest, locale, (language) =>
								readText(join(path, "_locales", language, "messages.json")),
							) ?? id
						return { id, name, version, path, borrowed, ...shortcutIn(manifest) }
					}).pipe(Effect.orElseSucceed(() => undefined))
					if (found) {
						installed.set(id, found)
						break
					}
				}
			}
		})
	/** Takes `id`'s latest package from the store, checked and read but not written. */
	const fetchPackage = (id: string) =>
		Effect.gen(function* () {
			const { publicKey, entries, manifest } = yield* store.download(id)
			if (!isRecord(manifest)) return yield* Effect.fail("The package has no manifest")
			const version = manifest["version"]
			if (typeof version !== "string" || !/^\d+(?:\.\d+){0,3}$/.test(version))
				return yield* Effect.fail("Invalid extension version")
			const name =
				manifestName(manifest, locale, (locale) => {
					const file = entries.find((entry) => entry.name === `_locales/${locale}/messages.json`)
					return file && new TextDecoder().decode(file.data)
				}) ?? id
			return { id, name, version, manifest, publicKey, entries }
		})

	/** Writes a package, with its key, into a folder of its version's. */
	const unpack = ({ id, name, version, manifest, publicKey, entries }: Fetched) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const folder = join(host.folder, id, `${version}_0`)
			yield* fs.remove(folder, { recursive: true, force: true })
			for (const entry of entries) {
				// Chrome refuses an unpacked folder with its store signatures in it.
				if (entry.name.startsWith("_metadata/") || entry.name === "manifest.json") continue
				const path = join(folder, entry.name)
				yield* fs.makeDirectory(join(path, ".."), { recursive: true })
				yield* fs.writeFile(path, entry.data)
			}
			const keyed = { ...manifest, key: Buffer.from(publicKey).toString("base64") }
			yield* fs.makeDirectory(folder, { recursive: true })
			yield* fs.writeFileString(join(folder, "manifest.json"), JSON.stringify(keyed, null, 2))
			return { id, path: realpathSync(folder), name, version, borrowed: false, ...shortcutIn(manifest) }
		})

	/** Removes every folder of `id`'s but `keep`, and its own folder when nothing is left in it. */
	const discard = (id: string, keep?: string) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const root = join(host.folder, id)
			if (!(yield* fs.exists(root))) return
			for (const version of yield* fs.readDirectory(root))
				if (join(root, version) !== keep)
					yield* fs.remove(join(root, version), { recursive: true, force: true })
			if ((yield* fs.readDirectory(root)).length === 0) yield* fs.remove(root, { recursive: true })
		}).pipe(Effect.ignore({ log: "Warn", message: "An extension's files were left behind" }))

	const install = (id: string, options?: { readonly ask: boolean }) =>
		lock.withPermits(1)(
			Effect.gen(function* () {
				if (!packageId(id) || !runtimes.some((runtime) => runtime.accepts?.(id) ?? true))
					return yield* failed(id)("No runtime accepts this extension")
				if (installed.has(id)) return true
				// Startup loads every installed folder: the package is kept in memory until approved.
				const fetched = yield* fetchPackage(id).pipe(Effect.mapError(failed(id)))
				const { name, manifest } = fetched
				if (options?.ask === true && !(yield* host.approveInstall({ id, name, manifest })))
					return false
				const approved = yield* unpack(fetched).pipe(Effect.mapError(failed(id)))
				installed.set(id, approved)
				yield* publish()
				if (!runtimes.some((runtime) => runtime.support(id) === "Available")) {
					installed.delete(id)
					yield* publish(id)
					yield* discard(id)
					return yield* failed(id)("No engine loaded the extension")
				}
				yield* discard(id, join(host.folder, id, approved.version + "_0"))
				return true
			}).pipe(Effect.provide(files)),
		)

	/** The versions the person did not want for what they ask for: each is asked about once while Bark runs. */
	const declined = new Set<string>()
	const busy = (id: string) => runtimes.some((runtime) => runtime.busy?.(id) === true)
	const runs = (runtime: ExtensionRuntime, each: Package) =>
		runtime.runs?.(each) ?? runtime.support(each.id) === "Available"

	/**
	 * Puts the store's newer `version` of an extension in the place of the one installed, without a word, as
	 * Chrome does; one that can do more than the last is asked about first. It waits for a later check while
	 * the extension's popup is open. The old version stays, and goes on running, when an engine that ran it
	 * does not load the new one. Its files stay until Bark next starts (`ready`), as a private profile may
	 * run them.
	 */
	const update = (id: string, version: string) =>
		Effect.gen(function* () {
			const old = installed.get(id)
			if (!old || !isAfter(version, old.version) || declined.has(`${id}@${version}`) || busy(id)) return
			const fetched = yield* fetchPackage(id)
			if (!isAfter(fetched.version, old.version)) return
			const could = new Set(installWarnings(manifestIn(old.path)))
			const added = installWarnings(fetched.manifest).filter((line) => !could.has(line))
			const { name, manifest } = fetched
			if (added.length > 0 && !(yield* host.approveInstall({ id, name, manifest, added }))) {
				declined.add(`${id}@${version}`)
				return
			}
			yield* lock.withPermits(1)(
				Effect.gen(function* () {
					// Removed, or its popup opened, while the package came or the person was asked.
					if (installed.get(id) !== old || busy(id)) return
					const ran = runtimes.filter((runtime) => runs(runtime, old))
					const next = yield* unpack(fetched)
					installed.set(id, next)
					yield* publish()
					const taken =
						ran.length > 0
							? ran.every((runtime) => runs(runtime, next))
							: runtimes.some((runtime) => runs(runtime, next))
					if (taken) return
					installed.set(id, old)
					yield* publish()
					yield* discard(id, join(host.folder, id, `${old.version}_0`))
					yield* Effect.logWarning(`No engine loaded version ${next.version} of ${old.name}`)
				}),
			)
		}).pipe(Effect.ignore({ log: "Warn", message: `Could not update the extension ${id}` }))

	const checkForUpdates = Effect.gen(function* () {
		const own = [...installed.values()].flatMap(({ id, version, borrowed }) =>
			borrowed ? [] : [{ id, version }],
		)
		if (own.length === 0) return
		const newest = yield* store.newest(own)
		yield* Effect.forEach(newest, ([id, version]) => update(id, version), { discard: true })
	}).pipe(
		Effect.provide(files),
		Effect.ignore({ log: "Warn", message: "Could not check the extensions for updates" }),
	)
	/** Keeps the installed extensions up to date for as long as it runs. */
	const updates = checkForUpdates.pipe(
		Effect.repeat(Schedule.spaced(UPDATE_EVERY)),
		Effect.delay(UPDATE_FIRST),
		Effect.asVoid,
	)

	const ready = lock
		.withPermits(1)(
			Effect.gen(function* () {
				yield* scan(host.folder, false)
				// What an update left behind.
				for (const { id, version } of installed.values())
					yield* discard(id, join(host.folder, id, `${version}_0`))
				if (host.borrowed && runtimes.some((runtime) => runtime.borrowed))
					yield* scan(host.borrowed, true)
				if (!installed.size) return
				for (const runtime of runtimes)
					if (runtime.disabled) for (const id of yield* runtime.disabled) installed.delete(id)
				yield* publish()
			}).pipe(
				Effect.provide(files),
				Effect.ignore({ log: "Warn", message: "Could not read extensions" }),
			),
		)
		.pipe(
			Effect.andThen(
				Effect.forEach(
					host.preinstall,
					(id) =>
						install(id).pipe(
							Effect.ignore({ log: "Warn", message: "Could not install extension" }),
						),
					{ discard: true },
				),
			),
		)
	const icon: Extensions["icon"] = (id, size) => {
		const path = installed.get(id)?.path
		if (!path) return undefined
		const file = manifestIcon(manifestIn(path), size)
		if (!file?.endsWith(".png")) return undefined
		try {
			const target = realpathSync(join(path, file))
			if (target.startsWith(join(path, "/"))) return new Uint8Array(readFileSync(target))
		} catch {
			return undefined
		}
		return undefined
	}
	return {
		ready,
		updates,
		catalog: {
			list: () =>
				[...installed.values()].map(({ id, name, version, shortcut }) => ({
					id,
					name,
					version,
					...(shortcut !== undefined && { shortcut }),
				})),
			has: (id: string) => installed.has(id),
			icon,
			install,
			changes,
			uninstall: (id: string) =>
				host.runFork(
					lock.withPermits(1)(
						Effect.gen(function* () {
							const found = installed.get(id)
							if (!found || found.borrowed) return
							installed.delete(id)
							yield* publish(id)
							yield* discard(id)
						}).pipe(Effect.provide(files)),
					),
				),
		},
	}
}
