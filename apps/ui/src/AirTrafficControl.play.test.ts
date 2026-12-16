import { LinkDestination, type ProfileId, ShellCommand } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import type { Browser } from "../../shell/src/browser.ts"
import { memoryBrowser, volatileProfiles } from "../../shell/src/engine/portable/test-browser.ts"
import { linkInbox } from "../../shell/src/links.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

const button = (name: string) => HtmlLocator.role("button", { name })
const radio = (name: string) => HtmlLocator.role("radio", { name })
const field = (name: string) => Locator.attr("aria-label", name)

/** A browser that takes links from other apps through `inbox`, as a host's `open-url` hands them over. */
const withLinks = (
	steps: Parameters<typeof withBrowserPlay>[0],
	options: Omit<NonNullable<Parameters<typeof withBrowserPlay>[2]>, "runtime"> = {},
) => {
	const inbox = linkInbox()
	return {
		inbox,
		run: () =>
			withBrowserPlay(steps, "Memory", {
				...options,
				runtime: memoryBrowser({ storage: volatileProfiles }, inbox),
			}),
	}
}

/** A second profile, "Work", made and left, so the first is on screen. */
const workProfile = (browser: Browser["Service"]) =>
	Effect.gen(function* () {
		const first = browser.state().activeProfileId
		browser.runUserAction("NewProfile", "Ui")
		yield* publishUntil("the second profile", () => browser.state().profiles.length === 2)
		browser.run(ShellCommand.cases.CloseOverlay.make({}))
		const work = browser.state().profiles.find((each) => each.id !== first)!
		browser.run(ShellCommand.cases.RenameProfile.make({ id: work.id, name: "Work" }))
		browser.run(ShellCommand.cases.SelectProfile.make({ id: first }))
		yield* publish
		return { first, work: work.id }
	})

/** Links from other apps open in a tab, not a Little Arc: the tabs Air Traffic Control watches. */
const inTabs = (browser: Browser["Service"]) =>
	browser.run(
		ShellCommand.cases.SetLinkRouteFallback.make({
			destination: LinkDestination.cases.MostRecent.make({}),
		}),
	)

/** The page of the tab on screen, as the memory engine names it. */
const shownPage = (browser: Browser["Service"]) => browser.contentsOf(browser.activeTabId()!)!.id

const routeTo = (browser: Browser["Service"], text: string, id: ProfileId) =>
	browser.run(
		ShellCommand.cases.AddLinkRoute.make({
			match: "Contains",
			text,
			destination: LinkDestination.cases.Profile.make({ id }),
		}),
	)

/** The address of the tab on screen. */
const shownUrl = (browser: Browser["Service"]) => {
	const state = browser.state()
	return state.tabs.find((tab) => tab.id === state.activeTabId)?.url
}

it("opens a Google Meet link from another app in a tab, as Arc's own route does, and the rest in a Little Arc", () => {
	const { inbox, run } = withLinks((_, browser) =>
		Effect.gen(function* () {
			expect(browser.state().linkRouting.routes.map(({ text }) => text)).toEqual(["meet.google.com"])
			inbox.deliver("https://meet.google.com/abc-defg-hij")
			yield* publishUntil(
				"the call's tab",
				() => shownUrl(browser) === "https://meet.google.com/abc-defg-hij",
			)
			expect(browser.state().littleArcs).toHaveLength(0)
			inbox.deliver("https://example.com/read")
			yield* publishUntil("the Little Arc", () => browser.state().littleArcs.length === 1)
			expect(browser.state().littleArcs[0]?.url).toBe("https://example.com/read")
		}),
	)
	return run()
})

it("sends a link from another app to the profile its first route names, which comes on screen", () => {
	const { inbox, run } = withLinks((_, browser) =>
		Effect.gen(function* () {
			const { first, work } = yield* workProfile(browser)
			routeTo(browser, "linear.app", work)
			// Is equal to: this page only, not the rest of the site.
			browser.run(
				ShellCommand.cases.AddLinkRoute.make({
					match: "Equals",
					text: "github.com/acme",
					destination: LinkDestination.cases.Profile.make({ id: work }),
				}),
			)
			yield* publish
			inbox.deliver("https://linear.app/acme/issue/BARK-1")
			yield* publishUntil("Work on screen", () => browser.state().activeProfileId === work)
			expect(shownUrl(browser)).toBe("https://linear.app/acme/issue/BARK-1")
			browser.run(ShellCommand.cases.SelectProfile.make({ id: first }))
			yield* publish
			inbox.deliver("https://github.com/acme/app")
			yield* publishUntil("the Little Arc", () => browser.state().littleArcs.length === 1)
			expect(browser.state().activeProfileId).toBe(first)
			// The default changed to a tab: what no route matches opens in the profile on screen.
			browser.run(
				ShellCommand.cases.SetLinkRouteFallback.make({
					destination: LinkDestination.cases.MostRecent.make({}),
				}),
			)
			yield* publish
			inbox.deliver("https://example.com/plain")
			yield* publishUntil("the plain tab", () => shownUrl(browser) === "https://example.com/plain")
			expect(browser.state().activeProfileId).toBe(first)
			expect(browser.state().littleArcs).toHaveLength(1)
		}),
	)
	return run()
})

it("never sends a link to the Private profile, nor routes an address typed there", () => {
	const { inbox, run } = withLinks((_, browser) =>
		Effect.gen(function* () {
			const { first, work } = yield* workProfile(browser)
			routeTo(browser, "linear.app", work)
			browser.runUserAction("NewPrivateProfile", "Ui")
			yield* publishUntil("the Private profile", () =>
				browser.state().profiles.some((each) => each.private),
			)
			const secret = browser.state().profiles.find((each) => each.private)!.id
			// A route to it is not kept, nor a default.
			routeTo(browser, "secret.example", secret)
			browser.run(
				ShellCommand.cases.SetLinkRouteFallback.make({
					destination: LinkDestination.cases.Profile.make({ id: secret }),
				}),
			)
			yield* publish
			expect(browser.state().linkRouting.routes.map(({ text }) => text)).toEqual([
				"meet.google.com",
				"linear.app",
			])
			expect(browser.state().linkRouting.fallback).toEqual({ _tag: "LittleArc" })
			// Typed in Private, it stays Private.
			browser.run(ShellCommand.cases.OpenTab.make({ input: "https://linear.app/private-look" }))
			yield* publish
			expect(browser.state().activeProfileId).toBe(secret)
			expect(shownUrl(browser)).toBe("https://linear.app/private-look")
			// A link from another app never opens in Private: Meet's goes to the profile shown before it.
			inbox.deliver("https://meet.google.com/xyz")
			yield* publishUntil("the call's profile", () => browser.state().activeProfileId === first)
			expect(shownUrl(browser)).toBe("https://meet.google.com/xyz")
		}),
	)
	return run()
})

it("opens an address typed in a new tab in the profile its route names, as Arc's ⌘T does", () => {
	const { run } = withLinks((_, browser) =>
		Effect.gen(function* () {
			const { first, work } = yield* workProfile(browser)
			routeTo(browser, "linear.app", work)
			yield* publish
			browser.run(ShellCommand.cases.OpenTab.make({ input: "https://linear.app/acme" }))
			// At once, as it opens: not a tab of this profile that its page then moves.
			expect(browser.state().activeProfileId).toBe(work)
			yield* publish
			expect(shownUrl(browser)).toBe("https://linear.app/acme")
			// Meet's route is to the most recent profile, the one in use: it stays.
			browser.run(ShellCommand.cases.OpenTab.make({ input: "https://meet.google.com/abc" }))
			yield* publish
			expect(browser.state().activeProfileId).toBe(work)
			expect(first).not.toBe(work)
		}),
	)
	return run()
})

it("follows a redirect to a routed address into its profile while the tab is on its way, then lets it be", () => {
	const { inbox, run } = withLinks(({ memory }, browser) =>
		Effect.gen(function* () {
			const { first, work } = yield* workProfile(browser)
			routeTo(browser, "linear.app", work)
			browser.run(
				ShellCommand.cases.SetLinkRouteFallback.make({
					destination: LinkDestination.cases.MostRecent.make({}),
				}),
			)
			yield* publish
			// A tracker's redirect, by script, a moment after its page loaded.
			inbox.deliver("https://mail.example/track?to=linear")
			yield* publishUntil(
				"the tracker's tab",
				() => shownUrl(browser) === "https://mail.example/track?to=linear",
			)
			const tracker = browser.contentsOf(browser.activeTabId()!)!.id
			yield* TestClock.adjust(1_000)
			memory.emit({ _tag: "Commit", id: tracker, url: "https://linear.app/acme/issue/1" })
			yield* publishUntil("Work on screen", () => browser.state().activeProfileId === work)
			expect(shownUrl(browser)).toBe("https://linear.app/acme/issue/1")
			// The tracker's tab went: the address opened anew in Work.
			browser.run(ShellCommand.cases.SelectProfile.make({ id: first }))
			yield* publish
			expect(browser.state().tabs.map((tab) => tab.url)).not.toContain(
				"https://mail.example/track?to=linear",
			)

			// Settled past the grace, a tab's own navigation stays in its profile.
			inbox.deliver("https://docs.example/")
			yield* publishUntil("the docs tab", () => shownUrl(browser) === "https://docs.example/")
			const docs = browser.contentsOf(browser.activeTabId()!)!.id
			yield* TestClock.adjust(3_000)
			memory.emit({ _tag: "Commit", id: docs, url: "https://linear.app/acme" })
			yield* publish
			expect(browser.state().activeProfileId).toBe(first)
			expect(shownUrl(browser)).toBe("https://linear.app/acme")
		}),
	)
	return run()
})

it("says where a tab went behind, in a toast, when its redirect is routed to a profile not on screen", () => {
	const { inbox, run } = withLinks(({ memory }, browser) =>
		Effect.gen(function* () {
			const { first, work } = yield* workProfile(browser)
			routeTo(browser, "linear.app", work)
			browser.run(
				ShellCommand.cases.SetLinkRouteFallback.make({
					destination: LinkDestination.cases.MostRecent.make({}),
				}),
			)
			yield* publish
			inbox.deliver("https://mail.example/track?to=linear")
			yield* publishUntil(
				"the tracker's tab",
				() => shownUrl(browser) === "https://mail.example/track?to=linear",
			)
			const tracker = browser.contentsOf(browser.activeTabId()!)!.id
			// The person moved on to another tab before the redirect came.
			browser.openTab("https://reading.example/", true, "Today")
			yield* publish
			memory.emit({ _tag: "Commit", id: tracker, url: "https://linear.app/acme/issue/2" })
			yield* publishUntil("the toast", () => browser.state().toast?.kind === "RoutedTab")
			expect(browser.state().toast).toMatchObject({ kind: "RoutedTab", title: "Work" })
			expect(browser.state().activeProfileId).toBe(first)
			expect(shownUrl(browser)).toBe("https://reading.example/")
		}),
	)
	return run()
})

it("adds, orders and removes routes in Settings, and keeps them after a restart", () =>
	withBrowserPlay(
		({ play }, browser) =>
			Effect.gen(function* () {
				const { work } = yield* workProfile(browser)
				browser.runUserAction("ShowSettings", "Ui")
				yield* publish
				yield* play.expect(button("Add Route")).toBeDisabled()
				yield* play.type(field("New route address"), "linear.app")
				yield* play.click(Locator.inside(field("New route opens in"), radio("Work")))
				yield* play.click(button("Add Route"))
				yield* publish
				expect(browser.state().linkRouting.routes.at(-1)).toMatchObject({
					match: "Contains",
					text: "linear.app",
					destination: { _tag: "Profile", id: work },
				})
				yield* play.click(Locator.inside(field("New route matches"), radio("Is equal to")))
				yield* play.type(field("New route address"), "figma.com/file/plan")
				yield* play.click(Locator.inside(field("New route opens in"), radio("Little Arc")))
				yield* play.keydown(field("New route address"), "Enter")
				yield* publish
				expect(browser.state().linkRouting.routes.map(({ text }) => text)).toEqual([
					"meet.google.com",
					"linear.app",
					"figma.com/file/plan",
				])
				yield* play.click(button("Move figma.com/file/plan up"))
				yield* publish
				yield* play.click(button("Remove meet.google.com"))
				yield* publish
				yield* play.click(Locator.inside(field("Links from other apps open in"), radio("A new tab")))
				yield* publish
				expect(browser.state().linkRouting).toMatchObject({
					routes: [
						{ match: "Equals", text: "figma.com/file/plan", destination: { _tag: "LittleArc" } },
						{ match: "Contains", text: "linear.app" },
					],
					fallback: { _tag: "MostRecent" },
				})
			}),
		"Memory",
		{
			afterRestart: (_, browser) =>
				Effect.sync(() => {
					expect(browser.state().linkRouting.routes.map(({ text }) => text)).toEqual([
						"figma.com/file/plan",
						"linear.app",
					])
					expect(browser.state().linkRouting.fallback).toEqual({ _tag: "MostRecent" })
				}),
		},
	))

it("moves a link once: a redirect back to the first route's profile stays where it was moved", () => {
	const { inbox, run } = withLinks(({ memory }, browser) =>
		Effect.gen(function* () {
			const { first, work } = yield* workProfile(browser)
			// Each route sends the other's redirect back: the app to Work, its sign-in to the first profile.
			routeTo(browser, "app.example", work)
			routeTo(browser, "login.example", first)
			inTabs(browser)
			yield* publish
			inbox.deliver("https://app.example/")
			yield* publishUntil("Work on screen", () => browser.state().activeProfileId === work)
			memory.emit({ _tag: "Commit", id: shownPage(browser), url: "https://login.example/" })
			yield* publishUntil(
				"the first profile on screen",
				() => browser.state().activeProfileId === first,
			)
			expect(shownUrl(browser)).toBe("https://login.example/")
			// Signed in, the page goes back to the app: the tab a redirect was moved to is not watched.
			memory.emit({ _tag: "Commit", id: shownPage(browser), url: "https://app.example/home" })
			yield* publish
			yield* publish
			expect(browser.state().activeProfileId).toBe(first)
			expect(shownUrl(browser)).toBe("https://app.example/home")
		}),
	)
	return run()
})

it("routes what was typed only as an address, never a search that names the site", () => {
	const { run } = withLinks((_, browser) =>
		Effect.gen(function* () {
			const { first, work } = yield* workProfile(browser)
			routeTo(browser, "linear.app", work)
			yield* publish
			browser.run(ShellCommand.cases.OpenTab.make({ input: "linear.app pricing" }))
			yield* publish
			expect(browser.state().activeProfileId).toBe(first)
			expect(shownUrl(browser)).toMatch(/^https:\/\/www\.google\.com\/search\?q=linear\.app/)
			browser.run(ShellCommand.cases.OpenTab.make({ input: "linear.app" }))
			expect(browser.state().activeProfileId).toBe(work)
		}),
	)
	return run()
})

it("stops watching a tab on a person's press, key or form, and on a failed load", () => {
	const { inbox, run } = withLinks(({ memory }, browser) =>
		Effect.gen(function* () {
			const { first, work } = yield* workProfile(browser)
			routeTo(browser, "linear.app", work)
			inTabs(browser)
			yield* publish
			const opened = (url: string) =>
				Effect.gen(function* () {
					inbox.deliver(url)
					yield* publishUntil(url, () => shownUrl(browser) === url)
					return shownPage(browser)
				})
			const stays = (id: number, url: string) =>
				Effect.gen(function* () {
					memory.emit({ _tag: "Commit", id, url })
					yield* publish
					yield* publish
					expect(browser.state().activeProfileId).toBe(first)
					expect(shownUrl(browser)).toBe(url)
				})
			// Clicked 1.5 seconds in, before the page had loaded: the person's link, not a redirect.
			const pressedIn = yield* opened("https://mail.example/pressed")
			yield* TestClock.adjust(1_500)
			memory.emit({
				_tag: "Pressed",
				id: pressedIn,
				shift: false,
				alt: false,
				meta: false,
				ctrl: false,
			})
			yield* stays(pressedIn, "https://linear.app/acme/pressed")
			// A key in the page, or a form sent, said by Bark's own link script.
			const typedIn = yield* opened("https://mail.example/typed")
			memory.emit({ _tag: "Message", id: typedIn, channel: Channel.link, payload: { _tag: "Gesture" } })
			yield* stays(typedIn, "https://linear.app/acme/typed")
			// Its first load failed: nothing is on its way.
			const failed = yield* opened("https://mail.example/failed")
			memory.emit({ _tag: "Failed", id: failed, message: "net::ERR_NAME_NOT_RESOLVED", code: -105 })
			yield* stays(failed, "https://linear.app/acme/failed")
		}),
	)
	return run()
})

it("keeps a redirect moved to another profile out of the first profile's history", () => {
	const { inbox, run } = withLinks(({ memory }, browser) =>
		Effect.gen(function* () {
			const { first, work } = yield* workProfile(browser)
			routeTo(browser, "linear.app", work)
			inTabs(browser)
			yield* publish
			inbox.deliver("https://mail.example/track?to=history")
			yield* publishUntil(
				"the tracker's tab",
				() => shownUrl(browser) === "https://mail.example/track?to=history",
			)
			memory.emit({ _tag: "Commit", id: shownPage(browser), url: "https://linear.app/acme/history" })
			yield* publishUntil("Work on screen", () => browser.state().activeProfileId === work)
			browser.run(ShellCommand.cases.SelectProfile.make({ id: first }))
			yield* publish
			// The palette has the profile's history.
			browser.runUserAction("NewTab", "Ui")
			yield* publish
			const sent = memory.commands.findLast(
				(command) => command.op === "message" && command.channel === Channel.history,
			)
			const history = JSON.stringify(sent !== undefined && "payload" in sent ? sent.payload : null)
			expect(history).toContain("https://mail.example/track?to=history")
			expect(history).not.toContain("https://linear.app/acme/history")
		}),
	)
	return run()
})

it("leaves a search picked in the palette where it is, though the site it searches for has a route", () => {
	const { run } = withLinks(({ play }, browser) =>
		Effect.gen(function* () {
			const { first } = yield* workProfile(browser)
			const work = browser.state().profiles.find((each) => each.id !== first)!.id
			routeTo(browser, "linear.app", work)
			yield* publish
			const address = HtmlLocator.role("combobox", { name: "Search or enter URL" })
			// YouTube's site search, for a text that reads as the routed address.
			browser.runUserAction("NewTab", "Ui")
			yield* publish
			yield* play.type(address, "yo")
			yield* play.keydown(address, "Tab")
			yield* play.type(address, "linear.app")
			yield* play.keydown(address, "Enter")
			yield* publish
			expect(browser.state().activeProfileId).toBe(first)
			expect(shownUrl(browser)).toMatch(/youtube\.com.*linear\.app/)
		}),
	)
	return run()
})

it("stops watching a tab the person sends elsewhere, or moves Back or Forward in", () => {
	const { inbox, run } = withLinks(({ memory }, browser) =>
		Effect.gen(function* () {
			const { first, work } = yield* workProfile(browser)
			routeTo(browser, "linear.app", work)
			inTabs(browser)
			yield* publish
			const stays = (url: string) =>
				Effect.gen(function* () {
					yield* publish
					yield* publish
					expect(browser.state().activeProfileId).toBe(first)
					expect(shownUrl(browser)).toBe(url)
				})
			// Typed into the tab's address (⌘L): the person's, and what it lands on is too.
			inbox.deliver("https://mail.example/typed-over")
			yield* publishUntil(
				"the tracker's tab",
				() => shownUrl(browser) === "https://mail.example/typed-over",
			)
			const typed = browser.activeTabId()!
			browser.run(
				ShellCommand.cases.NavigateTab.make({ id: typed, input: "https://linear.app/acme/typed" }),
			)
			memory.emit({ _tag: "Commit", id: shownPage(browser), url: "https://linear.app/acme/typed" })
			yield* stays("https://linear.app/acme/typed")
			// A swipe back the host made itself, along the tab's history.
			inbox.deliver("https://mail.example/swiped")
			yield* publishUntil("the second tab", () => shownUrl(browser) === "https://mail.example/swiped")
			memory.emit({
				_tag: "Commit",
				id: shownPage(browser),
				url: "https://linear.app/acme/swiped",
				entry: "Move",
				by: -1,
			})
			yield* stays("https://linear.app/acme/swiped")
		}),
	)
	return run()
})

it("matches a link from another app as the URL parser reads it, not as its text runs", () => {
	const { inbox, run } = withLinks((_, browser) =>
		Effect.gen(function* () {
			const { first, work } = yield* workProfile(browser)
			browser.run(ShellCommand.cases.RemoveLinkRoute.make({ id: "google-meet" }))
			browser.run(
				ShellCommand.cases.AddLinkRoute.make({
					match: "Equals",
					text: "meet.google.com",
					destination: LinkDestination.cases.Profile.make({ id: work }),
				}),
			)
			inTabs(browser)
			yield* publish
			// evil.example's page, by the parser: the backslash ends its host.
			inbox.deliver("https://evil.example\\@meet.google.com")
			yield* publishUntil("its tab", () => (shownUrl(browser) ?? "").includes("evil.example"))
			expect(browser.state().activeProfileId).toBe(first)
		}),
	)
	return run()
})
