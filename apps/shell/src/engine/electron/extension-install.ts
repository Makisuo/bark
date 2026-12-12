/**
 * Installing an extension from the Chrome Web Store after asking, for what Settings installs: the store's
 * own button asks through `installChromeWebStore`'s `beforeInstall`, but its `installExtension` downloads
 * and loads in one go. So this downloads it, shows the person its name and manifest, and loads what they
 * allow or deletes what they do not.
 */
import { Effect, type FileSystem } from "effect"
import { app, type Session as ElectronSession } from "electron"
import { downloadExtension } from "electron-chrome-web-store"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { manifestName } from "../../extension-manifest.ts"
import { ExtensionInstallFailed, type ExtensionInstallRequest } from "@bark/engine"

/** What `electron-chrome-web-store` installs to when it is given no directory. */
const defaultExtensionsPath = () => join(app.getPath("userData"), "Extensions")

/**
 * BOUNDARY: a file of the extension's, or `undefined` when it has none there. Synchronous, as
 * `manifestName` reads the messages of each locale it tries as it goes.
 */
const readText = (path: string) => {
	try {
		return readFileSync(path, "utf8")
	} catch {
		return undefined
	}
}

/**
 * Installs `id` once `approve` allows it: `true` when it is in (or already was), `false` when the person
 * cancelled, which leaves nothing behind.
 */
export const installAsking = (
	fs: FileSystem.FileSystem,
	native: ElectronSession,
	id: string,
	extensionsPath: string | undefined,
	approve: (request: ExtensionInstallRequest) => Effect.Effect<boolean>,
) =>
	Effect.gen(function* () {
		if (native.extensions.getExtension(id) !== null) return true
		const directory = extensionsPath ?? defaultExtensionsPath()
		const attempt = <A>(run: () => Promise<A>) =>
			Effect.tryPromise({ try: run, catch: (cause) => new ExtensionInstallFailed({ id, cause }) })
		const unpacked = yield* attempt(() => downloadExtension(id, directory))
		const discard = Effect.gen(function* () {
			yield* fs.remove(unpacked, { recursive: true, force: true })
			// Its folder too, unless another version of it is still in there.
			if ((yield* fs.readDirectory(join(directory, id))).length === 0)
				yield* fs.remove(join(directory, id))
		}).pipe(Effect.ignore({ log: "Warn", message: "A declined extension's files were left behind" }))
		const approved = yield* Effect.gen(function* () {
			const text = yield* fs
				.readFileString(join(unpacked, "manifest.json"))
				.pipe(Effect.mapError((cause) => new ExtensionInstallFailed({ id, cause })))
			// BOUNDARY: the manifest as the extension wrote it; `manifestName` and `installWarnings` decode it.
			const manifest: unknown = yield* Effect.try({
				try: () => JSON.parse(text),
				catch: (cause) => new ExtensionInstallFailed({ id, cause }),
			})
			const name =
				manifestName(manifest, app.getLocale(), (locale) =>
					readText(join(unpacked, "_locales", locale, "messages.json")),
				) ?? id
			return yield* approve({ id, name, manifest })
		}).pipe(Effect.onError(() => discard))
		if (!approved) {
			yield* discard
			return false
		}
		yield* attempt(() => native.extensions.loadExtension(unpacked)).pipe(Effect.onError(() => discard))
		return true
	})
