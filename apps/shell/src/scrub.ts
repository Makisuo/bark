/**
 * What is taken out of Bark's traces and logs before they leave the Mac (`telemetry.ts`). Spans, logs and
 * the errors in them say what failed, but their text is whatever an error put there: a file's path under
 * the user's home, a page's address, an email. Every string in an OTLP payload goes through `scrubText`:
 *
 * - Bark's profile folder reads `<userData>` and the app's own files `<app>`, keeping the file in them.
 * - Any other path where a user's things are (a home, a disk, a temporary folder) reads `…` from where it
 *   starts to the closing quote or the line's end, so no user name or file name goes, even one with
 *   spaces, commas or brackets in it.
 * - An address keeps its scheme, and its host only when it is one Bark talks to itself (`KNOWN_HOSTS`);
 *   an IP address reads `<ip>`, a host a connection failed to reach `<host>`, an email `<email>`.
 *
 * Attributes that describe the machine, or a request's address piece by piece (`DROPPED_KEYS`), are left
 * out whole. What no pattern can know, words of a page's in an error's message, is why Bark's own code
 * puts no page text in its logs.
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
const EMAIL_PATTERN = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g

/** The address as far as it can go: its scheme, and its host when it is one of Bark's own. */
const shortUrl = (_match: string, scheme: string, authority: string) => {
	const host = authority.split("@").pop()?.split(":")[0]?.toLowerCase() ?? ""
	return KNOWN_HOSTS.has(host) ? `${scheme}://${host}` : `${scheme}://…`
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
		scrubbed = scrubbed.replace(URL_PATTERN, shortUrl).replace(DATA_PATTERN, "data:…")
		for (const [pattern, name] of known) scrubbed = scrubbed.replace(pattern, name)
		if (home !== null) scrubbed = scrubbed.replace(home, "~")
		return scrubbed
			.replace(PATH_PATTERN, (path) => (path.startsWith("~") ? "~/…" : "…"))
			.replace(FAILED_HOST_PATTERN, "$1 <host>")
			.replace(BARE_HOST_PATTERN, "<host>/…")
			.replace(IP_PATTERN, "<ip>")
			.replace(EMAIL_PATTERN, "<email>")
	}
}

/** An OTLP attribute: `{ key, value }`. */
const isAttribute = Schema.is(Schema.Struct({ key: Schema.String, value: Schema.Unknown }))
/** Whether the item is an attribute about the machine, left out. */
const isDropped = (item: unknown) =>
	isAttribute(item) &&
	(DROPPED_KEYS.has(item.key) || DROPPED_PREFIXES.some((prefix) => item.key.startsWith(prefix)))

/** BOUNDARY: an OTLP JSON payload, of any shape; every string in it scrubbed, machine attributes dropped. */
export const scrubPayload = (payload: unknown, scrubText: (text: string) => string): unknown => {
	if (typeof payload === "string") return scrubText(payload)
	if (Array.isArray(payload))
		return payload.filter((item) => !isDropped(item)).map((item) => scrubPayload(item, scrubText))
	if (typeof payload === "object" && payload !== null)
		return Object.fromEntries(
			Object.entries(payload).map(([key, value]) => [key, scrubPayload(value, scrubText)]),
		)
	return payload
}
