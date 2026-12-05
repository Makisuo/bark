/**
 * What is taken out of Bark's traces and logs before they leave the Mac (`telemetry.ts`). Spans, logs and
 * the errors in them say what failed, but their text is whatever an error put there: a file's path under
 * the user's home, a page's address, an email. Every string in an OTLP payload goes through `scrubText`:
 *
 * - Bark's profile folder reads `<userData>` and the app's own files `<app>`, keeping the file in them.
 * - Any other path where a user's things are (a home, a disk, a temporary folder) reads `[REDACTED:path]`
 *   from where it starts to the closing quote or the line's end, so no user name or file name goes, even
 *   one with spaces, commas or brackets in it.
 * - An address keeps its scheme, and its host only when it is one Bark talks to itself (`KNOWN_HOSTS`);
 *   the rest reads `[REDACTED]`. An IP address reads `[REDACTED:ip]`, a host a connection failed to reach
 *   `[REDACTED:host]`, an email `[REDACTED:email]`.
 * - A host written on its own, without a scheme, reads `[REDACTED:url]` with a path after it and
 *   `[REDACTED:host]` without one. Without a path only a name ending in a top-level domain people browse
 *   (`BARE_HOST_TLDS`) is taken for a host, so `main.js`, `Bark.app` and `service.name` stay as they are.
 * - An extension's id reads `[REDACTED:extension]`.
 *
 * Attributes that describe the machine, or a request's address piece by piece (`DROPPED_KEYS`), are left
 * out whole, and their keys listed in `maple.redacted.keys`. The markers and that list are Maple's
 * redaction convention, so the traces show what was hidden instead of reading as if it was never there.
 * What no pattern can know, words of a page's in an error's message, is why Bark's own code puts no page
 * text in its logs.
 */
import { Schema } from "effect"

/** The folders on this Mac whose names say who uses it, replaced by a placeholder. */
export interface Places {
	readonly userData: string
	readonly app: string
	readonly home: string
}

/** The hosts Bark itself talks to, which say nothing about the user. */
const KNOWN_HOSTS: ReadonlySet<string> = new Set([
	"api.github.com",
	"github.com",
	"barkbrowser.com",
	"events.barkbrowser.com",
	"chromewebstore.google.com",
	"clients2.google.com",
])

/** Attributes about the machine, the process, or where a request went, never sent. */
const DROPPED_KEYS: ReadonlySet<string> = new Set([
	"host.name",
	"host.id",
	"process.command",
	"process.command_args",
	"process.command_line",
	"process.executable.path",
	"process.executable.name",
	"process.owner",
	"process.pid",
	"process.parent_pid",
	"user.name",
	"enduser.id",
	"url.query",
	"url.path",
	"url.fragment",
	"server.address",
	"client.address",
	"network.peer.address",
	"network.local.address",
])
/** Whole families of attributes never sent: a request's and a response's headers. */
const DROPPED_PREFIXES: ReadonlyArray<string> = ["http.request.header.", "http.response.header."]

/** Text longer than this is cut: a log line or a stack has said what it has to by then. */
const MAX_LENGTH = 8192

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** An address with a scheme, to the next space: brackets and quotes in it are the address's. */
const URL_PATTERN = /\b([a-z][a-z0-9+.-]*):\/\/([^\s/'"<>?#]*)\S*/gi
const DATA_PATTERN = /\bdata:\S+/gi
/**
 * A path where a user's things are, from where it starts to a quote or the line's end: a home (any user's,
 * however the system spells it), another disk, a temporary folder.
 */
const PATH_PATTERN =
	/(?<=^|[\s'"(=:,])(?:~[/\\]|\/(?:Users|home|Volumes|private|tmp|var|mnt|media|opt)\/|[a-z]:\\)[^'"\n]*/gim
const IP_PATTERN = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g
/** The host a connection failed to reach, as Node's network errors name it. */
const FAILED_HOST_PATTERN =
	/\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH)\s+[^\s'"]+/g
/** A host and path written without a scheme, standing on its own. */
const BARE_HOST_PATTERN = /(?<=^|[\s'"(=])(?:[\w-]+\.)+[a-z]{2,}(?::\d+)?\/\S*/gi
/**
 * A dotted name standing on its own, which is a host when it ends in one of `BARE_HOST_TLDS`. A full stop
 * after it ends a sentence; a letter, `@` or another label after it makes it something else.
 */
const BARE_NAME_PATTERN = /(?<=^|[\s'"(=,:])(?:[\w-]+\.)+([a-z]{2,})(?::\d+)?(?![\w@-]|\.[\w-])/gi
/**
 * The top-level domains a host on its own is known by: the common ones and the names of private networks.
 * Ones that are also file extensions or code's words (`.app`, `.zip`, `.md`, `.sh`, `.name`, `.py`) are
 * left out, so a file or an attribute is not taken for a host; such a host is still hidden with a path.
 */
const BARE_HOST_TLDS: ReadonlySet<string> = new Set([
	"com",
	"net",
	"org",
	"edu",
	"gov",
	"mil",
	"int",
	"io",
	"dev",
	"ai",
	"co",
	"me",
	"us",
	"uk",
	"ca",
	"au",
	"nz",
	"ie",
	"de",
	"fr",
	"nl",
	"be",
	"ch",
	"at",
	"es",
	"it",
	"se",
	"no",
	"dk",
	"fi",
	"pl",
	"cz",
	"eu",
	"jp",
	"cn",
	"kr",
	"tw",
	"hk",
	"sg",
	"in",
	"br",
	"ru",
	"info",
	"biz",
	"xyz",
	"online",
	"site",
	"cloud",
	"tech",
	"local",
	"lan",
	"internal",
	"intranet",
	"corp",
	"home",
	"onion",
	"example",
])
/** A Chrome extension's id: 32 letters from a to p. */
const EXTENSION_ID_PATTERN = /\b[a-p]{32}\b/g
const EMAIL_PATTERN = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g

/** Maple's marker for a value that was hidden; `kind` says what it was. */
const REDACTED = "[REDACTED]"
const redacted = (kind: string) => `[REDACTED:${kind}]`
/** The attribute listing the keys left out, which Maple shows as removed. */
const REDACTED_KEYS = "maple.redacted.keys"

/** The address as far as it can go: its scheme, and its host when it is one of Bark's own. */
const shortUrl = (match: string, scheme: string, authority: string) => {
	const host = authority.split("@").pop()?.split(":")[0]?.toLowerCase() ?? ""
	if (!KNOWN_HOSTS.has(host)) return `${scheme}://${REDACTED}`
	const rest = match.slice(scheme.length + 3 + authority.length)
	return rest === "" || rest === "/" ? `${scheme}://${host}` : `${scheme}://${host}/${REDACTED}`
}

/** A host on its own, hidden unless it is one of Bark's own; anything else dotted is left as it is. */
const shortName = (match: string, tld: string) => {
	const host = match.split(":")[0]?.toLowerCase() ?? ""
	return BARE_HOST_TLDS.has(tld.toLowerCase()) && !KNOWN_HOSTS.has(host) ? redacted("host") : match
}

/** Makes `scrubText` for this Mac's folders. */
export const makeScrubText = (places: Places) => {
	// Each only as a whole folder, so `/Users/ada` is not found in `/Users/ada2`.
	const known = [
		[places.userData, "<userData>"],
		[places.app, "<app>"],
	]
		.filter(([path]) => path !== undefined && path.length > 1)
		.map(
			([path, name]) =>
				[new RegExp(`${escape(path ?? "")}(?=[/\\\\'"\\s)]|$)`, "g"), name ?? ""] as const,
		)
	const home = places.home.length > 1 ? new RegExp(`${escape(places.home)}(?=[/\\\\'"\\s)]|$)`, "g") : null

	return (text: string): string => {
		let scrubbed = text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text
		scrubbed = scrubbed.replace(URL_PATTERN, shortUrl).replace(DATA_PATTERN, `data:${REDACTED}`)
		for (const [pattern, name] of known) scrubbed = scrubbed.replace(pattern, name)
		if (home !== null) scrubbed = scrubbed.replace(home, "~")
		return scrubbed
			.replace(PATH_PATTERN, (path) =>
				path.startsWith("~") ? `~/${redacted("path")}` : redacted("path"),
			)
			.replace(FAILED_HOST_PATTERN, `$1 ${redacted("host")}`)
			.replace(BARE_HOST_PATTERN, redacted("url"))
			.replace(BARE_NAME_PATTERN, shortName)
			.replace(IP_PATTERN, redacted("ip"))
			.replace(EMAIL_PATTERN, redacted("email"))
			.replace(EXTENSION_ID_PATTERN, redacted("extension"))
	}
}

/** An OTLP attribute: `{ key, value }`. */
const isAttribute = Schema.is(Schema.Struct({ key: Schema.String, value: Schema.Unknown }))
/** The key of an attribute about the machine, left out; `null` for anything kept. */
const droppedKey = (item: unknown): string | null =>
	isAttribute(item) &&
	(DROPPED_KEYS.has(item.key) || DROPPED_PREFIXES.some((prefix) => item.key.startsWith(prefix)))
		? item.key
		: null

/** `maple.redacted.keys` as an OTLP string-array attribute. */
const redactedKeysAttribute = (keys: ReadonlyArray<string>) => ({
	key: REDACTED_KEYS,
	value: { arrayValue: { values: keys.map((key) => ({ stringValue: key })) } },
})

/**
 * BOUNDARY: an OTLP JSON payload, of any shape; every string in it scrubbed, machine attributes dropped
 * and listed in `maple.redacted.keys` beside the attributes they were dropped from.
 */
export const scrubPayload = (payload: unknown, scrubText: (text: string) => string): unknown => {
	if (typeof payload === "string") return scrubText(payload)
	if (Array.isArray(payload)) {
		const removed = [...new Set(payload.map(droppedKey).filter((key) => key !== null))]
		const kept = payload
			.filter((item) => droppedKey(item) === null)
			.map((item) => scrubPayload(item, scrubText))
		return removed.length === 0 ? kept : [...kept, redactedKeysAttribute(removed)]
	}
	if (typeof payload === "object" && payload !== null)
		return Object.fromEntries(
			Object.entries(payload).map(([key, value]) => [key, scrubPayload(value, scrubText)]),
		)
	return payload
}
