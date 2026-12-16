import type { CookieDetails } from "@bark/engine"
/**
 * Arc, as the import reads it from disk and from the Keychain: its sidebar (`arc.ts`), its cookies and
 * its Web Store extensions (`arc-profile.ts`). `browser.ts` shows the result and does the importing. Arc
 * keeps its files in one folder on macOS and in its package's folder on Windows (`arcDirectoriesOf`).
 * Its cookies come over on macOS alone, where the Keychain has their key.
 */
import { type ArcCookies, ArcImport } from "@bark/protocol"
import { Clock, Context, Data, Effect, FileSystem, Layer, Option, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { type ArcArchived, parseArcArchive, parseArcSidebar } from "./arc.ts"
import { arcDirectoriesOf, placesFrom } from "./places.ts"
import {
	arcExtensions,
	cookieDetails,
	cookieKey,
	cookieRowsIn,
	decryptCookie,
	expiresAt,
	siteOf,
} from "./arc-profile.ts"

/** Arc's sidebar file in the folder where Arc keeps its sidebar, the icons of what is in it, and its profile. */
const sidebarFileIn = (arcDir: string) => join(arcDir, "StorableSidebar.json")
/** Arc's Archive, beside its sidebar, with its tabs' icons in `ArchiveItemsFaviconCache`. */
const archiveFileIn = (arcDir: string) => join(arcDir, "StorableArchiveItems.json")
const profileDirIn = (arcDir: string) => join(arcDir, "User Data", "Default")

/**
 * BOUNDARY: a file that may be missing reads as `null`. Read synchronously: the parsers of Arc's sidebar
 * and extensions (`arc.ts`, `arc-profile.ts`) ask for each item's icon as they go, and are pure but for
 * this lookup.
 */
const readBytes = (file: string): Buffer | null => {
	try {
		return readFileSync(file)
	} catch {
		return null
	}
}

/**
 * The biggest icon an import keeps of a sidebar tab: most are a few KB, a site's big touch icon about 16 KB,
 * and each is kept in the profile.
 */
const MAX_SIDEBAR_ICON_BYTES = 32 * 1024
/** The biggest icon an import keeps of an archived tab: a profile's Archive may hold 500 of them. */
const MAX_ARCHIVED_ICON_BYTES = 8 * 1024

/**
 * An Arc item's icon from `cache` (each named by the MD5 of its item's id) as a data URL, or `null` when
 * Arc has none or keeps one bigger than `maxBytes`.
 */
const arcFavicon =
	(arcDir: string, cache: "SidebarItemsFaviconCache" | "ArchiveItemsFaviconCache", maxBytes: number) =>
	(id: string): string | null => {
		const bytes = readBytes(join(arcDir, cache, createHash("md5").update(id).digest("hex")))
		return bytes === null || bytes.length > maxBytes
			? null
			: `data:image/png;base64,${bytes.toString("base64")}`
	}

/** A pinned or Today tab's icon, from Arc's sidebar cache. */
export const sidebarFavicon = (arcDir: string) =>
	arcFavicon(arcDir, "SidebarItemsFaviconCache", MAX_SIDEBAR_ICON_BYTES)
/** An archived tab's icon, from Arc's Archive cache. */
export const archivedFavicon = (arcDir: string) =>
	arcFavicon(arcDir, "ArchiveItemsFaviconCache", MAX_ARCHIVED_ICON_BYTES)

/** Arc's sidebar file could not be read: `missing` when Arc is not on this Mac. */
class ArcUnreadable extends Data.TaggedError("ArcUnreadable")<{
	readonly missing: boolean
	readonly reason: string
}> {}

/** `security` would not give Arc's Keychain item: the user refused, or there is none. */
class ArcKeychainRefused extends Data.TaggedError("ArcKeychainRefused")<{}> {}

/** Something the import could not bring over, said as the sheet shows it. */
class ArcImportProblem extends Data.TaggedError("ArcImportProblem")<{ readonly message: string }> {}

const cookiesProblem = (error: { readonly message: string }) =>
	new ArcImportProblem({ message: `Couldn't read Arc's cookies (${error.message}).` })

export class Arc extends Context.Service<Arc>()("bark/Arc", {
	make: Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const places = placesFrom(process.env, homedir())

		/**
		 * The folder Arc keeps its files in on this computer, the first of the places it may be that has
		 * its sidebar or its profile, or none when Arc is not here.
		 */
		const directory = Effect.gen(function* () {
			const packages =
				process.platform === "win32"
					? yield* fs
							.readDirectory(join(places.localAppData, "Packages"))
							.pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
					: []
			for (const candidate of arcDirectoriesOf(process.platform, places, packages)) {
				const found = yield* Effect.all([
					fs.exists(sidebarFileIn(candidate)),
					fs.exists(join(candidate, "User Data")),
				]).pipe(Effect.orElseSucceed(() => [false, false]))
				if (found.some(Boolean)) return Option.some(candidate)
			}
			return Option.none<string>()
		}).pipe(Effect.withSpan("Arc.directory"))

		/** Arc's sidebar file, where the themes of its spaces are, when Arc is here. */
		const sidebarFile = directory.pipe(Effect.map(Option.map(sidebarFileIn)))

		/**
		 * Arc's cookies (not partitioned ones, which Bark cannot set) and the database's version, read from
		 * a copy since Arc keeps the file locked while it runs. The copy goes once it is read.
		 */
		const readCookieRows = Effect.gen(function* () {
			const arcDir = yield* directory.pipe(
				Effect.flatMap(Effect.fromOption),
				Effect.mapError(() => new ArcImportProblem({ message: "Arc isn't on this computer." })),
			)
			const temporary = yield* fs.makeTempDirectoryScoped({ prefix: "bark-arc-" })
			const source = join(profileDirIn(arcDir), "Cookies")
			const copy = join(temporary, "Cookies")
			yield* fs.copyFile(source, copy)
			for (const suffix of ["-wal", "-shm"])
				yield* fs.copyFile(`${source}${suffix}`, `${copy}${suffix}`).pipe(Effect.ignore)
			const database = yield* Effect.acquireRelease(
				Effect.try(() => new DatabaseSync(copy, { readOnly: true })),
				(opened) => Effect.sync(() => opened.close()),
			)
			return yield* Effect.try(() => cookieRowsIn(database))
		}).pipe(Effect.scoped, Effect.mapError(cookiesProblem), Effect.withSpan("Arc.readCookieRows"))

		/**
		 * How many of Arc's cookies are still good, and for how many sites; `null` when there are none, or
		 * off macOS, where Bark has no way to their key.
		 */
		const countCookies: Effect.Effect<ArcCookies | null> = readCookieRows.pipe(
			Effect.filterOrFail(() => process.platform === "darwin"),
			Effect.map(({ rows }): ArcCookies | null => {
				const now = Date.now() / 1000
				const live = rows.filter((row) => {
					const expires = expiresAt(row)
					return expires === null || expires > now
				})
				return live.length === 0
					? null
					: {
							count: live.length,
							sites: new Set(live.map(({ host_key }) => siteOf(host_key))).size,
						}
			}),
			Effect.orElseSucceed(() => null),
		)

		const readSidebar = (arcDir: string) =>
			fs.readFileString(sidebarFileIn(arcDir)).pipe(
				Effect.mapError(
					(error) =>
						new ArcUnreadable({
							missing: error.reason._tag === "NotFound",
							reason: error.message,
						}),
				),
			)

		/**
		 * Arc's archived tabs that can come over, newest first, and the icon Arc keeps of each by its id; none
		 * when Arc has no Archive or it cannot be read.
		 */
		const readArchive: Effect.Effect<{
			readonly tabs: ReadonlyArray<ArcArchived>
			readonly faviconFor: (id: string) => string | null
		}> = Effect.gen(function* () {
			const arcDir = yield* directory
			if (Option.isNone(arcDir)) return { tabs: [], faviconFor: () => null }
			const text = yield* fs
				.readFileString(archiveFileIn(arcDir.value))
				.pipe(Effect.orElseSucceed(() => ""))
			return {
				tabs: parseArcArchive(text, yield* Clock.currentTimeMillis) ?? [],
				faviconFor: archivedFavicon(arcDir.value),
			}
		}).pipe(Effect.withSpan("Arc.readArchive"))

		/** What the import sheet shows once Arc is read: the library, or why there is none. */
		const readLibrary = Effect.fn("Arc.readLibrary")(
			function* (installedExtensions: ReadonlySet<string>) {
				const arcDir = yield* directory
				if (Option.isNone(arcDir)) return ArcImport.cases.NotFound.make({})
				const sidebar = parseArcSidebar(
					yield* readSidebar(arcDir.value),
					sidebarFavicon(arcDir.value),
				)
				if (sidebar === null)
					return ArcImport.cases.Failed.make({
						reason: "Arc's sidebar is in a format Bark doesn't know.",
					})
				const cookies = yield* countCookies
				const profileDir = profileDirIn(arcDir.value)
				const preferences = readBytes(join(profileDir, "Secure Preferences"))
				const extensions =
					preferences === null
						? []
						: arcExtensions(
								preferences.toString("utf8"),
								(path) => readBytes(join(profileDir, "Extensions", path)),
								installedExtensions,
							)
				// How many archived tabs would land depends on the profiles, so the browser counts them, reading
				// the Archive once (`archiveLanding`).
				return ArcImport.cases.Ready.make({
					library: { ...sidebar, cookies, extensions, archived: 0 },
				})
			},
			Effect.catchTag("ArcUnreadable", ({ missing, reason }) =>
				Effect.succeed(
					missing ? ArcImport.cases.NotFound.make({}) : ArcImport.cases.Failed.make({ reason }),
				),
			),
		)

		/**
		 * The "Arc Safe Storage" password, from the login Keychain. macOS asks the user whether Bark may
		 * read it; a refusal, which `security` reports by how it exits, fails with a problem saying so.
		 */
		const safeStoragePassword = Effect.gen(function* () {
			const security = yield* spawner.spawn(
				ChildProcess.make("/usr/bin/security", [
					"find-generic-password",
					"-w",
					"-s",
					"Arc Safe Storage",
				]),
			)
			const [output, exitCode] = yield* Effect.all(
				[Stream.mkString(Stream.decodeText(security.stdout)), security.exitCode],
				{ concurrency: "unbounded" },
			)
			if (Number(exitCode) !== 0) return yield* new ArcKeychainRefused()
			return output.trim()
		}).pipe(
			Effect.scoped,
			Effect.mapError(
				() =>
					new ArcImportProblem({
						message: "Sign-ins weren't imported: access to Arc's Keychain item was refused.",
					}),
			),
			Effect.withSpan("Arc.safeStoragePassword"),
		)

		/**
		 * Copies Arc's cookies into each of Bark's profiles that `setCookies` sets them in, asking the
		 * Keychain once, and says how many were set in the one that took the most.
		 */
		const importCookies = Effect.fn("Arc.importCookies")(function* (
			setCookies: ReadonlyArray<(details: CookieDetails) => Effect.Effect<void, unknown>>,
		) {
			const password = yield* safeStoragePassword
			const key = cookieKey(password)
			const { rows, version } = yield* readCookieRows
			const now = Date.now() / 1000
			let encrypted = 0
			let decrypted = 0
			const cookies = rows.flatMap((row) => {
				if (row.encrypted_value.length > 0) encrypted += 1
				const value =
					row.encrypted_value.length > 0
						? decryptCookie(row.encrypted_value, key, version)
						: row.value
				if (value === null) return []
				if (row.encrypted_value.length > 0) decrypted += 1
				const details = cookieDetails(row, value, now)
				return details === null ? [] : [details]
			})
			if (encrypted > 0 && decrypted === 0)
				return yield* new ArcImportProblem({
					message: "Sign-ins weren't imported: Arc's cookies couldn't be decrypted.",
				})
			const counts = yield* Effect.forEach(setCookies, (setCookie) =>
				Effect.forEach(
					cookies,
					(details) =>
						setCookie(details).pipe(
							Effect.as(1),
							Effect.orElseSucceed(() => 0),
						),
					{ concurrency: 32 },
				).pipe(Effect.map((set) => set.reduce((sum: number, each) => sum + each, 0))),
			)
			return Math.max(0, ...counts)
		})

		return { directory, sidebarFile, readLibrary, readArchive, importCookies }
	}),
}) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(NodeServices.layer))
}
