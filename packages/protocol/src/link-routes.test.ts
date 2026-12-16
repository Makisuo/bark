import { describe, expect, it } from "vitest"
import {
	DEFAULT_LINK_ROUTING,
	externalLinkDestination,
	keptLinkRouteText,
	LINK_REDIRECT_GRACE_MS,
	LinkDestination,
	type LinkRoute,
	linkRouteFor,
	linkRouteMatches,
	MAX_LINK_ROUTE_TEXT,
	routedProfile,
	stillRedirecting,
} from "./link-routes.ts"
import { ProfileId } from "./profile.ts"

const work = ProfileId.make("work")
const home = ProfileId.make("home")
const route = (
	match: LinkRoute["match"],
	text: string,
	destination: LinkDestination = LinkDestination.cases.MostRecent.make({}),
): LinkRoute => ({
	id: text,
	match,
	text,
	destination,
})

describe("linkRouteMatches", () => {
	// Each case as Arc 1.170 answered the links handed to it.
	it("ignores case, the scheme and a leading www. on both sides", () => {
		const contains = route("Contains", "https://example.com/atc-scheme")
		expect(linkRouteMatches(contains, "http://example.com/atc-scheme")).toBe(true)
		expect(linkRouteMatches(contains, "https://www.example.com/atc-scheme")).toBe(true)
		expect(linkRouteMatches(route("Contains", "ATC-CASE"), "https://example.com/atc-case")).toBe(true)
	})

	it("looks through the query and fragment for Contains", () => {
		expect(linkRouteMatches(route("Contains", "atc-order"), "https://example.com/?x=atc-order")).toBe(
			true,
		)
		expect(linkRouteMatches(route("Contains", "atc-recent"), "https://example.com/#atc-recent")).toBe(
			true,
		)
	})

	it("compares host and path for Is equal to, without the query, fragment or trailing slash", () => {
		const equals = route("Equals", "example.com/atc-eq")
		for (const url of [
			"https://example.com/atc-eq?x=1",
			"https://example.com/atc-eq#frag",
			"http://example.com/atc-eq",
			"https://www.EXAMPLE.com/atc-eq/",
		])
			expect(linkRouteMatches(equals, url)).toBe(true)
		expect(linkRouteMatches(equals, "https://example.com/atc-eq/more")).toBe(false)
		expect(linkRouteMatches(route("Equals", "example.com"), "https://example.com/")).toBe(true)
	})

	it("matches nothing with no text", () => {
		expect(linkRouteMatches(route("Contains", "  "), "https://example.com/")).toBe(false)
	})
})

describe("externalLinkDestination", () => {
	it("opens Google Meet in a tab and the rest in a Little Arc, before anything is changed", () => {
		expect(externalLinkDestination(DEFAULT_LINK_ROUTING, "https://meet.google.com/abc-defg-hij")).toEqual(
			{
				destination: { _tag: "MostRecent" },
				routed: true,
			},
		)
		expect(externalLinkDestination(DEFAULT_LINK_ROUTING, "https://example.com/")).toEqual({
			destination: { _tag: "LittleArc" },
			routed: false,
		})
	})

	it("takes the first route that matches, in order", () => {
		const routing = {
			routes: [
				route("Contains", "github.com/acme", LinkDestination.cases.Profile.make({ id: work })),
				route("Contains", "github.com", LinkDestination.cases.Profile.make({ id: home })),
			],
			fallback: LinkDestination.cases.MostRecent.make({}),
		}
		expect(externalLinkDestination(routing, "https://github.com/acme/app").destination).toEqual({
			_tag: "Profile",
			id: work,
		})
		expect(externalLinkDestination(routing, "https://github.com/other").destination).toEqual({
			_tag: "Profile",
			id: home,
		})
	})

	it("routes web addresses only", () => {
		expect(linkRouteFor([route("Contains", "meet")], "file:///Users/me/meet.html")).toBeUndefined()
		expect(linkRouteFor([route("Contains", "meet")], "mailto:meet@example.com")).toBeUndefined()
	})
})

describe("routedProfile", () => {
	const routes = [
		route("Contains", "linear.app", LinkDestination.cases.Profile.make({ id: work })),
		route("Contains", "meet.google.com"),
		route("Contains", "figma.com", LinkDestination.cases.LittleArc.make({})),
	]
	const all = () => true

	it("moves a typed or redirected address only to the profile a route names", () => {
		expect(routedProfile(routes, "https://linear.app/acme", home, all)).toBe(work)
		// The most recent profile is the one in use, and a typed URL is not put in a Little Arc.
		expect(routedProfile(routes, "https://meet.google.com/x", home, all)).toBeNull()
		expect(routedProfile(routes, "https://figma.com/file/1", home, all)).toBeNull()
		expect(routedProfile(routes, "https://example.com/", home, all)).toBeNull()
	})

	it("stays where it is in the profile already, or when that profile is gone or Private", () => {
		expect(routedProfile(routes, "https://linear.app/acme", work, all)).toBeNull()
		expect(routedProfile(routes, "https://linear.app/acme", home, () => false)).toBeNull()
	})
})

describe("stillRedirecting", () => {
	it("watches a tab until its first page loads, and for the grace after", () => {
		expect(stillRedirecting({ settledAt: null }, 50_000)).toBe(true)
		expect(stillRedirecting({ settledAt: 1_000 }, 1_000 + LINK_REDIRECT_GRACE_MS)).toBe(true)
		expect(stillRedirecting({ settledAt: 1_000 }, 1_001 + LINK_REDIRECT_GRACE_MS)).toBe(false)
	})
})

describe("keptLinkRouteText", () => {
	it("keeps what was typed, trimmed, and none of nothing or a page's worth", () => {
		expect(keptLinkRouteText("  https://Linear.app ")).toBe("https://Linear.app")
		expect(keptLinkRouteText("   ")).toBeNull()
		expect(keptLinkRouteText("a".repeat(MAX_LINK_ROUTE_TEXT + 1))).toBeNull()
	})
})
