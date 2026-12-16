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

/** Both sides as Arc compares them: lower case, without the scheme or a leading `www.`. */
const normalized = (url: string) => {
	const lower = url.trim().toLowerCase()
	const scheme = lower.indexOf("://")
	const rest = scheme === -1 ? lower : lower.slice(scheme + 3)
	return rest.startsWith("www.") ? rest.slice(4) : rest
}

/** Host and path only: no query, no fragment, no trailing slashes. */
const pageOf = (normal: string) => {
	const end = normal.search(/[?#]/)
	return (end === -1 ? normal : normal.slice(0, end)).replace(/\/+$/, "")
}

/**
 * Whether `route` matches `url`, as Arc 1.170 matched the links handed to it: case, the scheme and a
 * leading `www.` never count. "Contains" looks through the whole rest, query and fragment too; "Is equal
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

/**
 * A tab opened from another app or typed in a new tab, still on its way to its first page: when that page
 * finished loading (`settledAt`, `null` while it loads).
 */
export interface LinkRedirectWatch {
	readonly settledAt: number | null
}

/** Whether a watched tab is still on its way, or within the grace after its first page loaded. */
export const stillRedirecting = (watch: LinkRedirectWatch, now: number) =>
	watch.settledAt === null || now - watch.settledAt <= LINK_REDIRECT_GRACE_MS

/**
 * Validated route text, trimmed: `null` when there is none, or too much. A route keeps what the user typed,
 * scheme and all; matching ignores it.
 */
export const keptLinkRouteText = (text: string) => {
	const trimmed = text.trim()
	return trimmed === "" || trimmed.length > MAX_LINK_ROUTE_TEXT ? null : trimmed
}
