/**
 * Reads what the import needs from Arc on disk and in the Keychain: its sidebar (`arc.ts`), its cookies
 * and its Web Store extensions (`arc-profile.ts`). `browser.ts` shows the result and does the importing.
 */
import { type ArcCookies, ArcImport } from "@bark/protocol"
import { Data, Effect, Option, Schema } from "effect"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { parseArcSidebar } from "./arc.ts"
import {
	arcExtensions,
	cookieDetails,
	type CookieDetails,
	cookieKey,
	CookieRow,
	decryptCookie,
	expiresAt,
	siteOf,
} from "./arc-profile.ts"

/** Where Arc keeps its sidebar, the icons of what is in it, and its Chromium profile. */
const ARC_DIR = join(homedir(), "Library", "Application Support", "Arc")
const PROFILE_DIR = join(ARC_DIR, "User Data", "Default")

/** BOUNDARY: a file that may be missing reads as `null`. */
const readBytes = (file: string): Buffer | null => {
	try {
		return readFileSync(file)
	} catch {
		return null
	}
}

/** An Arc item's cached icon (named by the MD5 of its id) as a data URL, or `null` when Arc has none. */
const arcFavicon = (id: string): string | null => {
	const bytes = readBytes(
		join(ARC_DIR, "SidebarItemsFaviconCache", createHash("md5").update(id).digest("hex")),
	)
	return bytes === null ? null : `data:image/png;base64,${bytes.toString("base64")}`
}

/** Arc's sidebar file could not be read: `missing` when Arc is not on this Mac. */
class ArcUnreadable extends Data.TaggedError("ArcUnreadable")<{
	readonly missing: boolean
	readonly reason: string
}> {}

/** Something the import could not bring over, said as the sheet shows it. */
class ArcImportProblem extends Data.TaggedError("ArcImportProblem")<{ readonly message: string }> {}

const decodeRow = Schema.decodeUnknownOption(CookieRow)
const decodeVersion = Schema.decodeUnknownOption(Schema.Struct({ value: Schema.String }))

const COOKIES_QUERY = `
	SELECT host_key, name, value, encrypted_value, path, expires_utc / 1000000 AS expires,
		is_secure, is_httponly, has_expires, samesite
	FROM cookies
	WHERE top_frame_site_key = ''`

/**
 * Arc's cookies (not partitioned ones, which Bark cannot set) and the database's version, read from a copy
 * since Arc keeps the file locked while it runs.
 */
const readCookieRows = Effect.try({
	try: () => {
		const dir = mkdtempSync(join(tmpdir(), "bark-arc-"))
		try {
			const copy = join(dir, "Cookies")
			copyFileSync(join(PROFILE_DIR, "Cookies"), copy)
			const database = new DatabaseSync(copy, { readOnly: true })
			try {
				const version = decodeVersion(
					database.prepare("SELECT value FROM meta WHERE key = 'version'").get(),
				)
				const rows = database
					.prepare(COOKIES_QUERY)
					.all()
					.flatMap((row) => Option.toArray(decodeRow(row)))
				return { rows, version: Option.isSome(version) ? Number(version.value.value) : 0 }
			} finally {
				database.close()
			}
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	},
	catch: (error) => new ArcImportProblem({ message: `Couldn't read Arc's cookies (${String(error)}).` }),
})

/** How many of Arc's cookies are still good, and for how many sites; `null` when there are none. */
const countCookies = readCookieRows.pipe(
	Effect.map(({ rows }): ArcCookies | null => {
		const now = Date.now() / 1000
		const live = rows.filter((row) => {
			const expires = expiresAt(row)
			return expires === null || expires > now
		})
		return live.length === 0
			? null
			: { count: live.length, sites: new Set(live.map(({ host_key }) => siteOf(host_key))).size }
	}),
	Effect.orElseSucceed(() => null),
)

/** What the import sheet shows once Arc is read: the library, or why there is none. */
export const readArcLibrary = (installedExtensions: ReadonlySet<string>) =>
	Effect.tryPromise({
		try: () => readFile(join(ARC_DIR, "StorableSidebar.json"), "utf8"),
		catch: (error) =>
			new ArcUnreadable({
				missing: error instanceof Error && "code" in error && error.code === "ENOENT",
				reason: String(error),
			}),
	}).pipe(
		Effect.flatMap((text): Effect.Effect<ArcImport> => {
			const sidebar = parseArcSidebar(text, arcFavicon)
			if (sidebar === null)
				return Effect.succeed(
					ArcImport.cases.Failed.make({
						reason: "Arc's sidebar is in a format Bark doesn't know.",
					}),
				)
			return countCookies.pipe(
				Effect.map((cookies) => {
					const preferences = readBytes(join(PROFILE_DIR, "Secure Preferences"))
					const extensions =
						preferences === null
							? []
							: arcExtensions(
									preferences.toString("utf8"),
									(path) => readBytes(join(PROFILE_DIR, "Extensions", path)),
									installedExtensions,
								)
					return ArcImport.cases.Ready.make({ library: { ...sidebar, cookies, extensions } })
				}),
			)
		}),
		Effect.catchTag("ArcUnreadable", ({ missing, reason }) =>
			Effect.succeed(
				missing ? ArcImport.cases.NotFound.make({}) : ArcImport.cases.Failed.make({ reason }),
			),
		),
	)

/**
 * The "Arc Safe Storage" password, from the login Keychain. macOS asks the user whether Bark may read it;
 * a refusal fails with a problem saying so.
 */
const safeStoragePassword = Effect.callback<string, ArcImportProblem>((resume) => {
	execFile(
		"/usr/bin/security",
		["find-generic-password", "-w", "-s", "Arc Safe Storage"],
		(error, stdout) =>
			resume(
				error === null
					? Effect.succeed(stdout.trim())
					: Effect.fail(
							new ArcImportProblem({
								message:
									"Sign-ins weren't imported: access to Arc's Keychain item was refused.",
							}),
						),
			),
	)
})

/** Copies Arc's cookies into Bark with `setCookie`, and says how many were set. */
export const importArcCookies = (setCookie: (details: CookieDetails) => Promise<void>) =>
	Effect.gen(function* () {
		const password = yield* safeStoragePassword
		const key = cookieKey(password)
		const { rows, version } = yield* readCookieRows
		const now = Date.now() / 1000
		const cookies = rows.flatMap((row) => {
			const value =
				row.encrypted_value.length > 0 ? decryptCookie(row.encrypted_value, key, version) : row.value
			const details = value === null ? null : cookieDetails(row, value, now)
			return details === null ? [] : [details]
		})
		if (rows.length > 0 && cookies.length === 0)
			return yield* new ArcImportProblem({
				message: "Sign-ins weren't imported: Arc's cookies couldn't be decrypted.",
			})
		const set = yield* Effect.forEach(
			cookies,
			(details) =>
				Effect.tryPromise(() => setCookie(details)).pipe(
					Effect.as(1),
					Effect.orElseSucceed(() => 0),
				),
			{ concurrency: 32 },
		)
		return set.reduce((sum: number, each) => sum + each, 0)
	})
