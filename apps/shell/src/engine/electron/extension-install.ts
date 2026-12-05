/**
 * Installing an extension from the Chrome Web Store after asking, for what Settings installs: the store's
 * own button asks through `installChromeWebStore`'s `beforeInstall`, but its `installExtension` downloads
 * and loads in one go. So this downloads it, shows the person its name and manifest, and loads what they
 * allow or deletes what they do not.
 */
import { Effect } from "effect"
import { app, type Session as ElectronSession } from "electron"
import { downloadExtension } from "electron-chrome-web-store"
import { readFileSync } from "node:fs"
import { readFile, rm, rmdir } from "node:fs/promises"
import { join } from "node:path"
import { manifestName } from "../../extension-manifest.ts"
import { ExtensionInstallFailed, type ExtensionInstallRequest } from "../Engine.ts"

/** What `electron-chrome-web-store` installs to when it is given no directory. */
const defaultExtensionsPath = () => join(app.getPath("userData"), "Extensions")

/** BOUNDARY: a file of the extension's, or `undefined` when it has none there. */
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
		const discard = Effect.promise(async () => {
			await rm(unpacked, { recursive: true, force: true })
			// Its folder too, unless another version of it is still in there.
			await rmdir(join(directory, id)).catch(() => undefined)
		})
		const approved = yield* Effect.gen(function* () {
			// BOUNDARY: the manifest as the extension wrote it; `manifestName` and `installWarnings` decode it.
			const manifest: unknown = yield* attempt(async () =>
				JSON.parse(await readFile(join(unpacked, "manifest.json"), "utf8")),
			)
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
