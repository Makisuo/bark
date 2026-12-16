/**
 * Air Traffic Control, as in Arc: routes that send a link to a profile, or to a Little Arc, by its address.
 * A link from another app goes through them in order, and the first that matches says where it opens;
 * anything else goes where the default says (a Little Arc, unless changed). A URL typed in a new tab, and
 * the redirects a routed or typed tab goes through before it settles, follow a route to a profile too.
 * Pure, so the shell and Settings agree, and tested without a window.
 */
import { Schema } from "effect"
import { ProfileId } from "./profile.ts"

/** How a route's text is compared with a link: "Contains", or "Is equal to" (host and path). */
export const LinkRouteMatch = Schema.Literals(["Contains", "Equals"])
export type LinkRouteMatch = typeof LinkRouteMatch.Type

/** What a match style says in Settings, as Arc words it. */
export const linkRouteMatchLabel = (match: LinkRouteMatch) =>
	match === "Contains" ? "Contains" : "Is equal to"

/**
 * Where a routed link opens. `MostRecent`: a tab in front in the profile the main window last showed
 * that is not Private. `Profile`: a tab in front in that profile, which comes on screen. `LittleArc`: a
 * Little Arc in the most recent profile, as a link from another app opens by default.
 */
export const LinkDestination = Schema.TaggedUnion({
	MostRecent: {},
	Profile: { id: ProfileId },
	LittleArc: {},
})
export type LinkDestination = typeof LinkDestination.Type

export const LinkRoute = Schema.Struct({
	id: Schema.String,
	match: LinkRouteMatch,
	/** What the link is compared with: `meet.google.com`, `github.com/my-org`. Empty matches nothing. */
	text: Schema.String,
	destination: LinkDestination,
})
export type LinkRoute = typeof LinkRoute.Type

export const LinkRouting = Schema.Struct({
	/** Checked in order: the first that matches wins. */
	routes: Schema.Array(LinkRoute),
	/** Where a link from another app that no route matches opens. */
	fallback: LinkDestination,
})
export type LinkRouting = typeof LinkRouting.Type

/** As many routes as Settings keeps; past this, one is removed before another is added. */
export const MAX_LINK_ROUTES = 100
/** The longest route text kept: a long address is still one, but not a pasted page. */
export const MAX_LINK_ROUTE_TEXT = 2048

/**
 * Arc's one route it adds of its own (`didSetDefaultGoogleMeetRoute`), so a call opens in a full window
 * with its camera and microphone, rather than in a Little Arc.
 */
export const GOOGLE_MEET_ROUTE: LinkRoute = {
	id: "google-meet",
	match: "Contains",
	text: "meet.google.com",
	destination: LinkDestination.cases.MostRecent.make({}),
}

/** The routes before the user changed any: Google Meet's, and links from other apps in a Little Arc. */
export const DEFAULT_LINK_ROUTING: LinkRouting = {
	routes: [GOOGLE_MEET_ROUTE],
	fallback: LinkDestination.cases.LittleArc.make({}),
}

/** A scheme at the start only: `a://b` inside a pattern's path is part of it. */
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//
/** The ports a scheme has without saying: `example.com:443` is `example.com`. */
const DEFAULT_PORT = /:(80|443)$/

/** RFC 3492's Bootstring bias, as it adapts after each code point is written. */
const adaptBias = (delta: number, points: number, first: boolean) => {
	let scaled = Math.floor(first ? delta / 700 : delta / 2)
	scaled += Math.floor(scaled / points)
	let k = 0
	while (scaled > 455) {
		scaled = Math.floor(scaled / 35)
		k += 36
	}
	return k + Math.floor((36 * scaled) / (scaled + 38))
}

const punyDigit = (digit: number) => String.fromCharCode(digit < 26 ? 97 + digit : 22 + digit)

/** A label in punycode (RFC 3492), without its `xn--`. */
const punycode = (label: string) => {
	const points = Array.from(label, (char) => char.codePointAt(0) ?? 0)
	const basic = points.filter((point) => point < 0x80)
	let output = String.fromCharCode(...basic) + (basic.length > 0 ? "-" : "")
	let n = 0x80
	let delta = 0
	let bias = 72
	let handled = basic.length
	while (handled < points.length) {
		const next = Math.min(...points.filter((point) => point >= n))
		delta += (next - n) * (handled + 1)
		n = next
		for (const point of points) {
			if (point < n) delta++
			if (point !== n) continue
			let q = delta
			for (let k = 36; ; k += 36) {
				const t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias
				if (q < t) break
				output += punyDigit(t + ((q - t) % (36 - t)))
				q = Math.floor((q - t) / (36 - t))
			}
			output += punyDigit(q)
			bias = adaptBias(delta, handled + 1, handled === basic.length)
			delta = 0
			handled++
		}
		delta++
		n++
	}
	return output
}

/**
 * The host as the engine hands it over, an international one in punycode (`münchen.de` is
 * `xn--mnchen-3ya.de`), so a route typed either way matches.
 */
const asciiHost = (host: string) =>
	host
		// The ideographic full stops a Japanese or Chinese keyboard types between labels are dots too.
		.split(/[.\u3002\uff0e\uff61]/)
		.map((label) =>
			Array.from(label).every((char) => char.charCodeAt(0) < 0x80)
				? label
				: `xn--${punycode(label.normalize("NFC").toLowerCase())}`,
		)
		.join(".")

/**
 * Both sides as Arc compares them, lower case, without the scheme or a leading `www.`, and as the address
 * is: without a user name and password (`meet.google.com@evil.example` is `evil.example`'s), a default
 * port or a trailing dot on the host, and with an international host in punycode.
 */
const normalized = (url: string) => {
	const lower = url.trim().toLowerCase()
	const scheme = SCHEME.exec(lower)
	const rest = scheme === null ? lower : lower.slice(scheme[0].length)
	const end = rest.search(/[/?#]/)
	const authority = end === -1 ? rest : rest.slice(0, end)
	const path = end === -1 ? "" : rest.slice(end)
	const host = authority.slice(authority.lastIndexOf("@") + 1).replace(DEFAULT_PORT, "")
	return asciiHost((host.startsWith("www.") ? host.slice(4) : host).replace(/\.+$/, "")) + path
}

/** Host and path only: no query, no fragment, no trailing slashes. */
const pageOf = (normal: string) => {
	const end = normal.search(/[?#]/)
	return (end === -1 ? normal : normal.slice(0, end)).replace(/\/+$/, "")
}

/**
 * Whether `route` matches `url`, as Arc 1.170 matched the links handed to it: case, the scheme, a
 * leading `www.`, a user name and password, a default port and a trailing dot never count. "Contains" looks through the whole rest, query and fragment too; "Is equal
 * to" compares host and path, so `example.com/a` equals `http://www.example.com/a/?x#y` but not
 * `example.com/a/b`. A route with no text matches nothing.
 */
export const linkRouteMatches = (route: Pick<LinkRoute, "match" | "text">, url: string) => {
	const want = normalized(route.text)
	if (want === "") return false
	const have = normalized(url)
	return route.match === "Contains" ? have.includes(want) : pageOf(have) === pageOf(want)
}

/** The first route that matches `url`, or `undefined`. Only web addresses are routed. */
export const linkRouteFor = (routes: ReadonlyArray<LinkRoute>, url: string) =>
	isRoutable(url) ? routes.find((route) => linkRouteMatches(route, url)) : undefined

const isRoutable = (url: string) => /^https?:\/\//i.test(url.trim())

/**
 * Where a link from another app opens: its first route's destination, and whether a route sent it there
 * (`routed`) rather than the default.
 */
export const externalLinkDestination = (routing: LinkRouting, url: string) => {
	const route = linkRouteFor(routing.routes, url)
	return route === undefined
		? { destination: routing.fallback, routed: false }
		: { destination: route.destination, routed: true }
}

/**
 * The profile a routed address moves to, or `null` to stay where it is: only a route to a profile moves
 * it, never the default, a route to the most recent profile (the one in use) or a Little Arc's, as Arc
 * routes a URL typed in a new tab. A profile that is gone, or Private (`available` says no), is none.
 */
export const routedProfile = (
	routes: ReadonlyArray<LinkRoute>,
	url: string,
	current: ProfileId,
	available: (id: ProfileId) => boolean,
): ProfileId | null => {
	const destination = linkRouteFor(routes, url)?.destination
	if (destination?._tag !== "Profile") return null
	return destination.id !== current && available(destination.id) ? destination.id : null
}

/**
 * How long after its first page loads a new tab may still be routed: a redirector that answers and moves
 * on by script or `<meta refresh>` (google.com/url?q=…) still lands where its route says.
 */
export const LINK_REDIRECT_GRACE_MS = 2_000

/** How long after it opens a tab may be routed at all, whether or not its first page ever loads. */
export const LINK_REDIRECT_LIMIT_MS = 10_000

/**
 * A tab opened from another app or typed in a new tab, on its way to its first page: when it opened
 * (`openedAt`), and when that page finished loading (`settledAt`, `null` while it loads). The shell ends
 * the watch at once on a person's press, key or form sent in the page, and on a load that failed: what
 * comes after is theirs, not a redirect's.
 */
export interface LinkRedirectWatch {
	readonly openedAt: number
	readonly settledAt: number | null
}

/**
 * Whether a watched tab may still be routed: on its way, or within the grace after its first page loaded,
 * and never past `LINK_REDIRECT_LIMIT_MS` from when it opened.
 */
export const stillRedirecting = (watch: LinkRedirectWatch, now: number) =>
	now - watch.openedAt <= LINK_REDIRECT_LIMIT_MS &&
	(watch.settledAt === null || now - watch.settledAt <= LINK_REDIRECT_GRACE_MS)

/**
 * Validated route text, trimmed: `null` when there is none, too much, or nothing left to match once the
 * scheme and `www.` are gone (`https://`, `www.`). A route keeps what the user typed, scheme and all;
 * matching ignores it.
 */
export const keptLinkRouteText = (text: string) => {
	const trimmed = text.trim()
	return trimmed.length > MAX_LINK_ROUTE_TEXT || normalized(trimmed) === "" ? null : trimmed
}
