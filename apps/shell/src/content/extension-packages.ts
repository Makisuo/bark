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
import { manifestIcon, manifestName, manifestShortcut } from "@bark/engine/extension-manifest"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, FileSystem, Layer, Option, Queue, Semaphore, Stream, type Cause } from "effect"
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http"
import { readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { extensionIdOf, readCrx, readZip } from "./crx.ts"

// The internal tab helper lived alongside user packages in earlier profiles.
const internal = "mphnednlfgfjienimfdonhkgjdfemfkf"
const packageId = (id: string) => /^[a-p]{32}$/.test(id) && id !== internal
// The format compatibility target for the Chrome Web Store source.
const storeVersion = "160.0.8195.82"
const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)

/** The Web Store's update service, which answers with a package or sends it on to one. */
const updateService = "https://clients2.google.com/service/update2/crx"

/** The Web Store's address of a package, for the Chrome version Bark's is. */
const packageUrl = (id: string, chromeVersion: string) =>
	`${updateService}?response=redirect&acceptformat=crx2,crx3` +
	`&prodversion=${chromeVersion}&x=${encodeURIComponent(`id=${id}&uc`)}`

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

interface PackageHost {
	readonly folder: string
	readonly borrowed: string | undefined
	readonly preinstall: ReadonlyArray<string>
	readonly approveInstall: SessionHandlers["extensions"]["approveInstall"]
	readonly runFork: (effect: Effect.Effect<void>) => void
}
type Package = ExtensionPackage & {
	readonly name: string
	readonly borrowed: boolean
	readonly shortcut?: string
}

export const extensionPackages = (host: PackageHost, runtimes: ReadonlyArray<ExtensionRuntime>) => {
	const locale = Intl.DateTimeFormat().resolvedOptions().locale
	const installed = new Map<string, Package>()
	const lock = Semaphore.makeUnsafe(1)
	// The store is sent no trace id, as `outside-http.ts` says; this layer may not import that one.
	const files = Layer.merge(
		NodeServices.layer,
		FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(HttpClient.TracerPropagationEnabled, false))),
	)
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
	/** Downloads `id` from the store and unpacks it, with its key, into a folder of its own. */
	const unpack = (id: string, ask: boolean) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const response = yield* HttpClient.get(packageUrl(id, storeVersion)).pipe(
				Effect.flatMap(HttpClientResponse.filterStatusOk),
				Effect.timeout("2 minutes"),
			)
			const bytes = new Uint8Array(yield* response.arrayBuffer)
			const { crx, entries, manifest } = yield* Effect.try(() => {
				const crx = readCrx(bytes)
				const entries = readZip(crx.zip)
				const text = entries.find((entry) => entry.name === "manifest.json")?.data
				// BOUNDARY: the manifest as the store packed it.
				const manifest: unknown =
					text === undefined ? undefined : JSON.parse(new TextDecoder().decode(text))
				return { crx, entries, manifest }
			})
			if (crx.id !== id) return yield* Effect.fail(`The store sent ${crx.id} for ${id}`)
			if (!isRecord(manifest)) return yield* Effect.fail("The package has no manifest")
			const version = manifest["version"]
			if (typeof version !== "string" || !/^\d+(?:\.\d+){0,3}$/.test(version))
				return yield* Effect.fail("Invalid extension version")
			// Startup loads every installed folder. Keep the package in memory until approved.
			const name =
				manifestName(manifest, locale, (locale) => {
					const file = entries.find((entry) => entry.name === `_locales/${locale}/messages.json`)
					return file && new TextDecoder().decode(file.data)
				}) ?? id
			if (ask && !(yield* host.approveInstall({ id, name, manifest }))) return undefined
			const folder = join(host.folder, id, `${version}_0`)
			yield* fs.remove(folder, { recursive: true, force: true })
			for (const entry of entries) {
				// Chrome refuses an unpacked folder with its store signatures in it.
				if (entry.name.startsWith("_metadata/") || entry.name === "manifest.json") continue
				const path = join(folder, entry.name)
				yield* fs.makeDirectory(join(path, ".."), { recursive: true })
				yield* fs.writeFile(path, entry.data)
			}
			const keyed = { ...manifest, key: Buffer.from(crx.publicKey).toString("base64") }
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
				const approved = yield* unpack(id, options?.ask === true).pipe(Effect.mapError(failed(id)))
				if (!approved) return false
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
	const ready = lock
		.withPermits(1)(
			Effect.gen(function* () {
				yield* scan(host.folder, false)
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
