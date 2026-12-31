/**
 * With both engines in the window, a Chromium tab whose page leads to a service that plays in WebKit goes
 * on there, and one whose protected media failed (Widevine) is asked whether to open its page in WebKit
 * (`EnginePrompt`), and goes on there from where its media was. What it was asked, what was answered Not
 * now, which tabs the person kept in Chromium and where media is to go on from are this module's own.
 */
import {
	type EnginePrompt,
	type EnginePromptAnswer,
	EnginePromptId,
	type MediaReport,
	type TabId,
} from "@bark/protocol"
import { Match } from "effect"
import { MAIN_WINDOW, shownIdsOf } from "@bark/browser-state"
import { type OpenTab, type Profile, urlOf } from "../browser-model.ts"
import {
	alwaysInWebKit,
	alwaysSiteOf,
	askedSiteOf,
	frameSiteOf,
	isSignInStep,
	leadsToWebKit,
	widevineOffer,
} from "../site-engines.ts"

/** A question whether to open a tab's page in WebKit (`EnginePrompt`), for the site it was asked for. */
interface EngineAsk {
	readonly id: EnginePromptId
	readonly site: string
	readonly always: boolean
}

export interface EngineAsksOptions {
	/** Whether both engines are in the window. */
	readonly supportsHandoff: boolean
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	/** The profile on screen. */
	readonly profile: () => Profile
	/** The tab on screen: in a split, its focused pane. */
	readonly shownTab: () => OpenTab | undefined
	/** Whether the tab is closing, its page asked to go. */
	readonly closing: (id: TabId) => boolean
	/** Whether an agent drives the tab, or the tab that opened it. */
	readonly driven: (open: OpenTab) => boolean
	readonly now: () => number
	/** Opens the tab's page again in the other engine at `url`; `swapped` runs once it is (`switchPage`). */
	readonly switchPage: (open: OpenTab, url: string, swapped?: () => void) => void
	/** Shows the question of the tab on screen, or takes it away (`syncPrompt`). */
	readonly syncPrompt: () => void
	readonly saveSiteEngines: (owner: Profile) => void
	/** Seeks the tab's media to `position` seconds. */
	readonly seekMedia: (id: TabId, position: number) => void
}

export const makeEngineAsks = ({
	supportsHandoff,
	tabs,
	profile,
	shownTab,
	closing,
	driven,
	now,
	switchPage,
	syncPrompt,
	saveSiteEngines,
	seekMedia,
}: EngineAsksOptions) => {
	/** Each tab's question, until it is answered or the tab leaves the site or Chromium. */
	const asks = new Map<TabId, EngineAsk>()
	let lastAsk = 0
	/** The sites answered Not now, by profile, which are not asked about again until Bark restarts. */
	const notNow = new Set<string>()
	const notNowKey = (owner: Profile, site: string) => `${owner.id} ${site}`
	/**
	 * Tabs the person opened in Chromium themselves (Open in Chromium), by the site they were on: their
	 * failures there ask nothing, and a site they go on to asks again.
	 */
	const keptInChromium = new WeakMap<OpenTab, string>()
	const keptOnSite = (open: OpenTab) => keptInChromium.get(open) === askedSiteOf(urlOf(open))
	/**
	 * Where a tab's media was as it left Chromium for WebKit, and the page it was on, for that page in
	 * WebKit to go on from. It goes as the tab goes to another page, stays in Chromium, or closes.
	 */
	const resumeAt = new Map<TabId, { readonly url: string; readonly position: number }>()
	/** The tabs signing in or up in Chromium at a service that plays in WebKit, which go there after it. */
	const signingIn = new WeakSet<OpenTab>()
	/**
	 * Takes a Chromium tab whose page went to a service that plays in WebKit by itself (`leadsToWebKit`) on
	 * to WebKit, which loads the page anew. A tab the person put in Chromium stays, as does one an agent
	 * drives, whose page would go from under it.
	 */
	const followToWebKit = (open: OpenTab, url: string) => {
		signingIn.delete(open)
		if (!supportsHandoff || open.engine !== "Chromium" || keptOnSite(open) || driven(open)) return
		const leads = (to: string) => leadsToWebKit(open.profile.siteEngines.choices, to)
		if (!leads(url)) return
		if (isSignInStep(url)) return void signingIn.add(open)
		const page = open.contents
		// Out of the page's own event: its page closes once the event is done with it.
		setImmediate(() => {
			if (tabs.get(open.id) !== open || open.contents !== page || closing(open.id)) return
			// The page may have rewritten its address, or gone on, since.
			const at = urlOf(open)
			if (leads(at) && !isSignInStep(at)) switchPage(open, at)
		})
	}
	/** Whether the tab is still on the site its question is about, in Chromium. */
	const askStands = (open: OpenTab, ask: EngineAsk) =>
		open.engine === "Chromium" && alwaysSiteOf(urlOf(open)) === ask.site

	/**
	 * The question of a tab on screen, for its prompt: the focused tab's, else another split pane's, so a
	 * pane's failure is asked about while it shows; `null` when none has a question that still stands.
	 */
	const shown = (): EnginePrompt | null => {
		const focused = shownTab()
		const onScreen = [focused, ...shownIdsOf(profile(), MAIN_WINDOW).map((id) => tabs.get(id))]
		const asking = onScreen.find((open) => {
			const ask = open === undefined ? undefined : asks.get(open.id)
			return open !== undefined && ask !== undefined && askStands(open, ask)
		})
		const ask = asking === undefined ? undefined : asks.get(asking.id)
		if (asking === undefined || ask === undefined) return null
		const owner = asking.profile
		// The Private profile's WebKit pages run no extensions (`docs/extensions.md`).
		const staying = owner.session.extensions
			.list()
			.filter(
				({ runtimes }) =>
					owner.private ||
					!runtimes?.some(({ engine, status }) => engine === "WebKit" && status === "Available"),
			)
			.map(({ name }) => name)
		return { id: ask.id, site: ask.site, always: ask.always, staying }
	}

	/** Opens the tab's page in WebKit, signed in, going on from where its media was. */
	const openInWebKit = (open: OpenTab) => {
		const url = urlOf(open)
		const media = open.media
		const playedSince = media?.playing === true ? (now() - open.mediaAt) / 1000 : 0
		const position =
			media === null || media.duration === null ? 0 : media.position + playedSince * media.rate
		keptInChromium.delete(open)
		// Kept once the page is WebKit's: not by a tab already unloading, nor a page that stays.
		switchPage(open, url, () => {
			if (position > 0) resumeAt.set(open.id, { url, position })
		})
	}

	return {
		shown,
		/** Drops the questions whose tab has gone, or left the site or Chromium. */
		prune: () => {
			for (const [tab, ask] of asks) {
				const open = tabs.get(tab)
				if (open === undefined || !askStands(open, ask)) asks.delete(tab)
			}
		},
		/**
		 * A Chromium tab's page says its Widevine failed (`widevine-page.ts`). Any page can say so, so nothing
		 * moves: the tab asks whether to open the page in WebKit, once it is on screen and nothing else is over
		 * it (`syncPrompt`). A word from a frame of another site than the tab's (it navigated meanwhile), from a
		 * tab the person put in Chromium, or about a site they keep there or answered Not now for, asks
		 * nothing; and a tab asks once.
		 */
		widevineFailed: (open: OpenTab, origin: string) => {
			if (!supportsHandoff || open.engine !== "Chromium" || closing(open.id) || keptOnSite(open)) return
			const url = urlOf(open)
			const site = alwaysSiteOf(url)
			// The frame that saw it is the tab's own site's: any of its hosts, but no shared-hosting neighbour.
			if (site === "" || frameSiteOf(origin) !== frameSiteOf(url)) return
			if (asks.has(open.id) || notNow.has(notNowKey(open.profile, site))) return
			const offer = widevineOffer(open.profile.siteEngines.choices, url, open.profile)
			if (offer === "None") return
			lastAsk += 1
			asks.set(open.id, { id: EnginePromptId.make(String(lastAsk)), site, always: offer === "Always" })
			syncPrompt()
		},
		/** The person's answer to a tab's question; one to a question gone, or that no longer stands, does nothing. */
		answer: (id: EnginePromptId, answer: EnginePromptAnswer) => {
			const asked = [...asks].find(([, ask]) => ask.id === id)
			if (asked === undefined) return
			const [tab, ask] = asked
			asks.delete(tab)
			const open = tabs.get(tab)
			if (open !== undefined && askStands(open, ask))
				Match.value(answer).pipe(
					Match.when("NotNow", () => void notNow.add(notNowKey(open.profile, ask.site))),
					// Pressed away from, as a click meant for the page may be: it closes, and asks again.
					Match.when("Dismiss", () => {}),
					Match.when("Once", () => openInWebKit(open)),
					Match.when("Always", () => {
						// Kept for the profile, and only where it was offered.
						if (ask.always) {
							open.profile.siteEngines = alwaysInWebKit(open.profile.siteEngines, urlOf(open))
							saveSiteEngines(open.profile)
						}
						openInWebKit(open)
					}),
					Match.exhaustive,
				)
			syncPrompt()
		},
		/**
		 * The person moved the tab to the other engine themselves (Open in Chromium or WebKit): put in Chromium,
		 * it is not asked to leave it again while on the site.
		 */
		movedByPerson: (open: OpenTab, url: string, destination: string) => {
			if (destination !== "Chromium") keptInChromium.delete(open)
			else keptInChromium.set(open, askedSiteOf(url))
		},
		/**
		 * The tab's page went to a new document at `url`: media to go on with is for the page it was playing
		 * on, and a service that plays in WebKit takes the tab there. What a form's POST was answered with
		 * (`post`) stays, as its address alone does not load it again.
		 */
		navigated: (open: OpenTab, url: string, post: boolean) => {
			if (resumeAt.get(open.id)?.url !== url) resumeAt.delete(open.id)
			if (post) signingIn.delete(open)
			else followToWebKit(open, url)
		},
		/** The tab's page moved to `url` within its document, as a sign-in that ends without another does. */
		navigatedInPage: (open: OpenTab, url: string) => {
			if (signingIn.has(open)) followToWebKit(open, url)
		},
		/** The tab's page stays in Chromium (it asked to stay as it switched): its media goes on there. */
		stayed: (id: TabId) => resumeAt.delete(id),
		/** A tab closed: its question and its media's place go with it. */
		forget: (id: TabId) => {
			asks.delete(id)
			resumeAt.delete(id)
		},
		/** The tab's page said where its media is: a page opened in WebKit goes on from where it was. */
		mediaReported: (open: OpenTab, report: MediaReport) => {
			const resume = resumeAt.get(open.id)
			if (
				resume === undefined ||
				open.engine !== "WebKit" ||
				urlOf(open) !== resume.url ||
				report.duration === null
			)
				return
			resumeAt.delete(open.id)
			seekMedia(open.id, resume.position)
		},
	}
}
