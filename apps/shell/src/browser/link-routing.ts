/**
 * Air Traffic Control as the browser has it: the routes (Settings ▸ General ▸ Air Traffic Control) that send
 * a link from another app, a typed address, or a redirect on the way to a tab's first page to a profile, the
 * watches on the tabs such a link opened, and the commands that change the routes. The routes are in a
 * cell, so changing them sends the UI the state.
 */
import type { Page } from "@bark/engine"
import {
	externalLinkDestination,
	keptLinkRouteText,
	type LinkDestination,
	type LinkRedirectWatch,
	type LinkRouting,
	MAX_LINK_ROUTES,
	type ProfileId,
	resolvesToAddress,
	routedProfile,
	stillRedirecting,
	type TabId,
	type TabZone,
} from "@bark/protocol"
import { Match } from "effect"
import { randomUUID } from "node:crypto"
import type { OpenTab, Profile } from "../browser-model.ts"
import type { Cell } from "./cell.ts"
import type { CommandHandlers } from "./commands.ts"

/**
 * The address as the URL parser reads it, which routes are matched against: `https://evil.example\@meet.google.com`
 * is evil.example's (`https://evil.example/@meet.google.com`), whatever its text says. As it is where it
 * does not parse, which no route then takes for a web address.
 */
const parsedHref = (url: string) => (URL.canParse(url) ? new URL(url).href : url)

export interface LinkRoutingOptions {
	readonly cell: <A>(initial: A) => Cell<A>
	readonly initial: LinkRouting
	/** Writes the routes, as they changed. */
	readonly save: (next: LinkRouting) => void
	readonly now: () => number
	readonly profiles: ReadonlyArray<Profile>
	/** The profile on screen. */
	readonly profile: () => Profile
	/** The profile on screen, or the last public one while the Private one is. */
	readonly publicProfile: () => Profile
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	readonly tabIdOf: (contents: Page) => TabId | undefined
	readonly tearingDown: () => boolean
	readonly selectProfile: (owner: Profile) => void
	readonly openTab: (owner: Profile, url: string, activate: boolean, zone: TabZone) => OpenTab
	/** `from`: the app the link came from, which the focus goes back to (`LittleArcWindow.source`). */
	readonly openLittleArc: (url: string, from?: string) => void
	readonly close: (open: OpenTab) => void
	readonly focusWindow: () => void
	/** Says, in a toast, that a tab behind went to `owner`. */
	readonly routedBehind: (owner: Profile) => void
	/** Opens Settings for an address of the browser's own pages; whether `input` was one. */
	readonly openedSettingsPage: (input: string) => boolean
	/** What was typed, as the address it loads. */
	readonly resolve: (input: string) => string
	/** Load a resolved address, waking the tab or switching its engine as needed. */
	readonly navigate: (open: OpenTab, url: string) => void
	/** Opens `url` in Chromium if its site is one Chromium has; whether it did. */
	readonly routeToChromium: (url: string) => boolean
	readonly searchEngine: () => Parameters<typeof resolvesToAddress>[1]
}

export const makeLinkRouting = (options: LinkRoutingOptions) => {
	const { profiles, tabs, now } = options
	const routing = options.cell(options.initial)
	/**
	 * The tabs a route or a typed URL opened, watched until they settle (`stillRedirecting`): a redirect on
	 * the way to their first page may still route them (`routeRedirect`).
	 */
	const watches = new WeakMap<OpenTab, LinkRedirectWatch>()

	/** A profile a route may send a link to: one still here, and never the Private one. */
	const routableProfile = (id: ProfileId) => profiles.find((each) => each.id === id && !each.private)
	const isRoutable = (id: ProfileId) => routableProfile(id) !== undefined

	/** Ends the watch on `open`: the person moved it themselves, or it has nowhere to be redirected from. */
	const stopWatching = (open: OpenTab | undefined) => {
		if (open !== undefined) watches.delete(open)
	}

	/** Ends the redirect watch on the tab whose page `contents` is: the person moved it themselves. */
	const stopWatchingPage = (contents: Page | undefined) => {
		const id = contents === undefined ? undefined : options.tabIdOf(contents)
		stopWatching(id === undefined ? undefined : tabs.get(id))
	}

	/**
	 * Watches a tab a link from another app or a typed address opened, on its way to its first page
	 * (`routeRedirect`). Never a Private tab's.
	 */
	const watch = (open: OpenTab) => {
		if (!open.profile.private) watches.set(open, { openedAt: now(), settledAt: null })
	}

	/** The tab's first page is in: a client redirect has a moment more to route it. */
	const settled = (open: OpenTab) => {
		const watched = watches.get(open)
		if (watched?.settledAt === null) watches.set(open, { ...watched, settledAt: now() })
	}

	/**
	 * Opens `url` in a tab in front in `owner`, which comes on screen with the main window, as Arc's route
	 * to a space does. `watched`: watched on its way to its first page (`routeRedirect`); a tab a redirect
	 * was routed to is not, so one link moves at most once, and two routes that send their redirects to
	 * each other's profiles cannot pass a page back and forth.
	 */
	const openRoutedTab = (owner: Profile, url: string, watched = true) => {
		options.selectProfile(owner)
		const open = options.openTab(owner, url, true, "Today")
		if (watched) watch(open)
		options.focusWindow()
	}

	/**
	 * A link from another app (`IncomingLinks`), where Air Traffic Control sends it: the first route that
	 * matches, else the default, a Little Arc unless changed. A route to a profile gone, or Private, opens
	 * in the most recent profile instead. A Little Arc is not watched for redirects. `from` is the app the
	 * link came from, which only a Little Arc gives the focus back to: a tab is there to stay in Bark for.
	 */
	const openIncomingLink = (link: string, from?: string) => {
		if (options.tearingDown()) return
		// Matched and opened as the parser reads it, so the route and the page agree on the host.
		const url = parsedHref(link)
		Match.value(externalLinkDestination(routing.get(), url).destination).pipe(
			Match.tagsExhaustive({
				LittleArc: () => options.openLittleArc(url, from),
				MostRecent: () => openRoutedTab(options.publicProfile(), url),
				Profile: ({ id }) => openRoutedTab(routableProfile(id) ?? options.publicProfile(), url),
			}),
		)
	}

	/**
	 * A watched tab's new address (`watches`): one a route sends to another profile opens there, once,
	 * unwatched, and the tab goes; whether it did. A page cannot change profiles, so the other loads the
	 * address anew: a link that works only once may be spent by the first load. The window follows a tab in
	 * front; one behind says where it went in a toast, as Arc's does.
	 */
	const routeRedirect = (open: OpenTab, url: string): boolean => {
		const watched = watches.get(open)
		if (watched === undefined) return false
		if (!stillRedirecting(watched, now())) {
			watches.delete(open)
			return false
		}
		const target = routedProfile(routing.get().routes, parsedHref(url), open.profile.id, isRoutable)
		const owner = target === null ? undefined : routableProfile(target)
		if (owner === undefined || open.profile.private) return false
		watches.delete(open)
		// Out of the page's own event: its tab closes once the event is done with it.
		setImmediate(() => {
			if (options.tearingDown() || tabs.get(open.id) !== open) return
			const profile = options.profile()
			const front = open.profile === profile && profile.activeTabId === open.id
			if (front) openRoutedTab(owner, url, false)
			else {
				options.openTab(owner, url, false, "Today")
				if (owner !== profile) options.routedBehind(owner)
			}
			options.close(open)
		})
		return true
	}

	/**
	 * Opens what was typed or pasted in a new tab: an address, a search, or one of Bark's own pages. An
	 * address a route sends to another profile opens there, as Arc's ⌘T does; never out of Private, and
	 * never a search, typed (`resolvesToAddress`) or picked in the palette (`search`), though its own address
	 * names the site searched for.
	 */
	const openInput = (input: string, search = false) => {
		if (options.openedSettingsPage(input)) return
		const url = options.resolve(input)
		if (options.routeToChromium(url)) return
		const profile = options.profile()
		if (profile.private || search || !resolvesToAddress(input, options.searchEngine()))
			return void options.openTab(profile, url, true, "Today")
		const routed = routedProfile(routing.get().routes, parsedHref(url), profile.id, isRoutable)
		const owner = routed === null ? undefined : routableProfile(routed)
		if (owner !== undefined) return openRoutedTab(owner, url)
		watch(options.openTab(profile, url, true, "Today"))
	}

	/** A route never names the Private profile, nor one that is gone: Settings offers neither. */
	const keepsOut = (destination: LinkDestination) =>
		destination._tag !== "Profile" || isRoutable(destination.id)

	const change = (next: LinkRouting) => {
		routing.set(next)
		options.save(next)
	}

	const commands: CommandHandlers<
		| "OpenTab"
		| "NavigateTab"
		| "AddLinkRoute"
		| "RemoveLinkRoute"
		| "MoveLinkRoute"
		| "SetLinkRouteFallback"
	> = {
		NavigateTab: ({ id, input }) => {
			const open = tabs.get(id)
			if (open === undefined || options.openedSettingsPage(input)) return
			stopWatching(open)
			const url = options.resolve(input)
			if (open.profile === options.profile() && options.routeToChromium(url)) return
			options.navigate(open, url)
		},
		OpenTab: ({ input, search }) => openInput(input, search === true),
		AddLinkRoute: (route) => {
			const current = routing.get()
			const text = keptLinkRouteText(route.text)
			if (text === null || current.routes.length >= MAX_LINK_ROUTES || !keepsOut(route.destination))
				return
			change({
				...current,
				routes: [
					...current.routes,
					{ match: route.match, text, destination: route.destination, id: randomUUID() },
				],
			})
		},
		RemoveLinkRoute: ({ id }) => {
			const current = routing.get()
			if (current.routes.some((route) => route.id === id))
				change({ ...current, routes: current.routes.filter((route) => route.id !== id) })
		},
		MoveLinkRoute: ({ id, up }) => {
			const routes = [...routing.get().routes]
			const from = routes.findIndex((route) => route.id === id)
			const to = from + (up ? -1 : 1)
			if (from === -1 || to < 0 || to >= routes.length) return
			const [moved] = routes.splice(from, 1)
			if (moved !== undefined) routes.splice(to, 0, moved)
			change({ ...routing.get(), routes })
		},
		SetLinkRouteFallback: ({ destination }) => {
			if (keepsOut(destination)) change({ ...routing.get(), fallback: destination })
		},
	}

	return {
		/** The routes, as the state shows them. */
		current: routing.get,
		watch,
		settled,
		stopWatching,
		stopWatchingPage,
		routeRedirect,
		openIncomingLink,
		openInput,
		commands,
	}
}
