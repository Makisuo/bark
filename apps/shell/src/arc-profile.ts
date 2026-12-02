/**
 * What the import takes from Arc's Chromium profile (`User Data/Default`): its cookies and the extensions
 * it installed from the Chrome Web Store. Pure, so it is tested without Arc, the Keychain or Electron;
 * `arc-import.ts` reads the files and the Keychain and hands them here.
 *
 * Arc encrypts each cookie's value the way Chrome on macOS does: AES-128-CBC with a key derived from the
 * "Arc Safe Storage" Keychain password, behind a `v10` prefix. Since the cookie database's version 24 the
 * plaintext starts with the SHA-256 of the cookie's domain, which is dropped here.
 */
import type { ArcExtension } from "@bark/protocol"
import { Option, Schema } from "effect"
import { createDecipheriv, pbkdf2Sync } from "node:crypto"

/** The key Chromium on macOS derives from the Safe Storage password. */
export const cookieKey = (password: string): Buffer => pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1")

const IV = Buffer.alloc(16, " ")
/** The cookie database version from which values start with their domain's SHA-256. */
const HASHED_DOMAIN_VERSION = 24

/** A cookie's value from its encrypted bytes, or `null` when they are not what this key encrypted. */
export const decryptCookie = (encrypted: Uint8Array, key: Buffer, version: number): string | null => {
	const bytes = Buffer.from(encrypted)
	if (bytes.subarray(0, 3).toString("latin1") !== "v10") return null
	try {
		const decipher = createDecipheriv("aes-128-cbc", key, IV)
		const plain = Buffer.concat([decipher.update(bytes.subarray(3)), decipher.final()])
		return (version >= HASHED_DOMAIN_VERSION ? plain.subarray(32) : plain).toString("utf8")
	} catch {
		return null
	}
}

/**
 * A row of Arc's `cookies` table, with the columns the import uses. `expires` is `expires_utc` in seconds
 * rather than microseconds, which the query divides so the number fits a JavaScript one exactly.
 */
export const CookieRow = Schema.Struct({
	host_key: Schema.String,
	name: Schema.String,
	value: Schema.String,
	encrypted_value: Schema.Uint8Array,
	path: Schema.String,
	expires: Schema.Finite,
	is_secure: Schema.Finite,
	is_httponly: Schema.Finite,
	has_expires: Schema.Finite,
	samesite: Schema.Finite,
})
export type CookieRow = typeof CookieRow.Type

/** Seconds between Chromium's epoch (1601) and Unix's. */
const CHROMIUM_EPOCH_OFFSET = 11_644_473_600

/** When the cookie expires in Unix seconds, or `null` for one that lasts the session. */
export const expiresAt = (row: CookieRow): number | null =>
	row.has_expires === 0 ? null : row.expires - CHROMIUM_EPOCH_OFFSET

/** What Electron's `cookies.set` takes, without depending on Electron's types here. */
export interface CookieDetails {
	readonly url: string
	readonly name: string
	readonly value: string
	readonly domain?: string
	readonly path: string
	readonly secure: boolean
	readonly httpOnly: boolean
	readonly expirationDate?: number
	readonly sameSite: "unspecified" | "no_restriction" | "lax" | "strict"
}

const SAME_SITE: ReadonlyArray<CookieDetails["sameSite"]> = ["no_restriction", "lax", "strict"]

/**
 * The cookie to set in Bark for a row of Arc's, given its value: `null` when it has expired. A host
 * cookie (`example.com`) stays host-only; a domain cookie (`.example.com`) keeps its domain.
 */
export const cookieDetails = (row: CookieRow, value: string, now: number): CookieDetails | null => {
	const expires = expiresAt(row)
	if (expires !== null && expires <= now) return null
	const host = row.host_key.replace(/^\./, "")
	const secure = row.is_secure !== 0
	const details: CookieDetails = {
		url: `${secure ? "https" : "http"}://${host}${row.path}`,
		name: row.name,
		value,
		path: row.path,
		secure,
		httpOnly: row.is_httponly !== 0,
		sameSite: SAME_SITE[row.samesite] ?? "unspecified",
	}
	const domain = row.host_key.startsWith(".") ? { domain: row.host_key } : {}
	return expires === null ? { ...details, ...domain } : { ...details, ...domain, expirationDate: expires }
}

const Manifest = Schema.Struct({
	name: Schema.String,
	default_locale: Schema.optionalKey(Schema.String),
	icons: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
})

const SecurePreferences = Schema.fromJsonString(
	Schema.Struct({
		extensions: Schema.Struct({
			settings: Schema.Record(
				Schema.String,
				Schema.Struct({
					/** 1 is an extension the user installed, as opposed to one built in or loaded unpacked. */
					location: Schema.optionalKey(Schema.Finite),
					from_webstore: Schema.optionalKey(Schema.Boolean),
					path: Schema.optionalKey(Schema.String),
					manifest: Schema.optionalKey(Manifest),
				}),
			),
		}),
	}),
)
const decodeSecurePreferences = Schema.decodeUnknownOption(SecurePreferences)

const Messages = Schema.fromJsonString(
	Schema.Record(Schema.String, Schema.Struct({ message: Schema.String })),
)
const decodeMessages = Schema.decodeUnknownOption(Messages)

/**
 * The extensions Arc installed from the Web Store, from its `Secure Preferences`, named and with icons
 * from its copies of them. `readFile` reads a file under Arc's `Extensions` directory, or gives `null`.
 */
export const arcExtensions = (
	securePreferences: string,
	readFile: (path: string) => Buffer | null,
	installed: ReadonlySet<string>,
): ReadonlyArray<ArcExtension> => {
	const preferences = decodeSecurePreferences(securePreferences)
	if (Option.isNone(preferences)) return []
	return Object.entries(preferences.value.extensions.settings).flatMap(([id, setting]) => {
		const { manifest, path } = setting
		if (setting.location !== 1 || setting.from_webstore !== true || manifest === undefined) return []
		const folder = path ?? id
		const localized = /^__MSG_(.+)__$/.exec(manifest.name)
		const messages =
			localized === null
				? Option.none()
				: decodeMessages(
						readFile(
							`${folder}/_locales/${manifest.default_locale ?? "en"}/messages.json`,
						)?.toString("utf8"),
					)
		const key = localized?.[1]?.toLowerCase()
		const name = Option.isSome(messages)
			? (Object.entries(messages.value).find(([each]) => each.toLowerCase() === key)?.[1].message ??
				manifest.name)
			: manifest.name
		const sizes = Object.keys(manifest.icons ?? {}).toSorted((a, b) => Number(b) - Number(a))
		const iconPath = sizes[0] === undefined ? undefined : manifest.icons?.[sizes[0]]
		const icon = iconPath === undefined ? null : readFile(`${folder}/${iconPath.replace(/^\//, "")}`)
		return [
			{
				id,
				name,
				icon: icon === null ? null : `data:image/png;base64,${icon.toString("base64")}`,
				installed: installed.has(id),
			},
		]
	})
}

/** The site a cookie is for, roughly: its host's last two labels (`mail.example.com` is `example.com`). */
export const siteOf = (host: string): string => host.replace(/^\./, "").split(".").slice(-2).join(".")
