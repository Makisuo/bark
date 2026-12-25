/** Visit journal, palette memory, search suggestions and clearing browsing data. */
import { Desktop } from "@bark/engine/desktop"
import {
	type BrowsingData,
	Channel,
	clearedSince,
	describeVisit,
	forgetHistorySince,
	forgetPage,
	forgetPicksOf,
	type HistoryEntry,
	keepSwitchesOf,
	learnPick,
	noteActionUse,
	noteSwitch,
	Overlay,
	type PaletteMemory,
	PalettePick,
	recordVisit,
	type ShellCommand,
	TabId,
	VisitPage,
} from "@bark/protocol"
import { Context, Effect, Layer, Schema } from "effect"
import { historyOf, live, type OpenTab, type Profile } from "../browser-model.ts"
import { atPin, samePage, SETTLING_HOME_MS } from "../pinned-page.ts"
import { BrowserPrefs } from "./BrowserPrefs.ts"
import { BrowserRuntime } from "./BrowserRuntime.ts"
import type { CommandHandlers } from "./commands.ts"
import { PageLifecycle } from "./PageLifecycle.ts"
import { ProfileRegistry } from "./ProfileRegistry.ts"
import { makeSearchSuggestions } from "./search-suggestions.ts"
import { SiteControls } from "./SiteControls.ts"
import { TabStore } from "./TabStore.ts"
import { WindowChrome } from "./WindowChrome.ts"

const encodeVisitPage = Schema.encodeSync(VisitPage)

/** The icon history keeps for a page: not an inline (`data:`) one, which would swell its file. */
const keptIcon = (favicon: string | null) => (favicon?.startsWith("data:") === true ? null : favicon)

export class BrowserHistory extends Context.Service<BrowserHistory>()("bark/browser/BrowserHistory", {
	make: Effect.gen(function* () {
		const runtime = yield* BrowserRuntime
		const browserPrefs = yield* BrowserPrefs
		const chrome = yield* WindowChrome
		const profileRegistry = yield* ProfileRegistry
		const tabStore = yield* TabStore
		const pageLifecycle = yield* PageLifecycle
		const siteControls = yield* SiteControls
		const desktop = yield* Desktop
		const { clock, runFork, publish } = runtime
		const { prefs } = browserPrefs
		const { window, overlayView, overlays } = chrome
		const { current } = profileRegistry
		const { tabs, tabPersistence } = tabStore
		const { downloads } = siteControls

		/** The journal's id for the visit each tab is on, which a rewrite in place or a title updates. */
		const visitIds = new WeakMap<OpenTab, number>()
		/** `journaled` says the profile's journal took the change, which it may not have (a full disk). */
		const changeHistory = (owner: Profile, history: ReadonlyArray<HistoryEntry>, journaled = false) => {
			if (history === owner.history || owner.private) return
			owner.history = history
			tabPersistence.historyChanged(owner, journaled)
		}

		const changePalette = (owner: Profile, palette: PaletteMemory) => {
			if (palette === owner.palette || owner.private) return
			owner.palette = palette
			tabPersistence.paletteChanged(owner)
		}

		const noteTabSwitch = (owner: Profile, id: TabId) => {
			// Asked of the tabs switched to alone, rather than of every tab there is.
			const open = { has: (tab: string) => tabs.get(TabId.make(tab))?.profile === owner }
			changePalette(
				owner,
				keepSwitchesOf(noteSwitch(owner.palette, id, clock.currentTimeMillisUnsafe()), open),
			)
		}

		const remember = (open: OpenTab, url: string, title: string, inPage: boolean, replace?: boolean) => {
			const previous = open.visited
			const before = open.committed
			open.visited = url
			open.url = url
			const now = clock.currentTimeMillisUnsafe()
			if (!inPage) {
				if (open.homing && open.pin !== null)
					open.pin = { ...open.pin, landed: samePage(url, open.pin.url) ? null : url }
				open.homing = false
				open.homeUntil = open.pin !== null && atPin(open.pin, url) ? now + SETTLING_HOME_MS : 0
			} else if (
				open.pin !== null &&
				now <= open.homeUntil &&
				previous !== null &&
				atPin(open.pin, previous) &&
				!atPin(open.pin, url)
			) {
				open.pin = { ...open.pin, landed: url }
				open.homeUntil = 0
			}
			tabPersistence.changed(open.profile)
			open.committed = historyOf(open)
			// A rewrite in place keeps Back and Forward as they were; a new page within it (`pushState`, a
			// fragment) adds an entry, and going Back or Forward moves along them.
			// The engine says when it knows (`replaceState`); otherwise Back and Forward staying as they were does.
			const rewritten =
				replace ??
				(inPage &&
					before !== null &&
					open.committed !== null &&
					before.index === open.committed.index &&
					before.entries.length === open.committed.entries.length)
			const replacing = rewritten && previous !== null ? previous : undefined
			let journaled = false
			if (open.profile.journal) {
				try {
					const id = open.profile.journal.record(
						url,
						title,
						now,
						rewritten ? visitIds.get(open) : undefined,
					)
					if (id === undefined) visitIds.delete(open)
					else visitIds.set(open, id)
					journaled = true
				} catch {
					void runFork(Effect.logWarning("Could not save a visit"))
				}
			}
			changeHistory(
				open.profile,
				recordVisit(
					open.profile.history,
					// A new page within the document keeps the document's icon, and the engine says no
					// other: unless it is given here, the visit would go without one.
					{ url, title, favicon: inPage ? keptIcon(open.favicon) : null },
					now,
					replacing,
				),
				journaled,
			)
		}

		const describePage = (
			open: OpenTab,
			page: { readonly url: string; readonly title: string; readonly favicon: string | null },
		) => {
			const owner = open.profile
			let journaled = false
			try {
				const id = visitIds.get(open)
				if (id !== undefined && page.title) owner.journal?.describe(page.url, page.title, id)
				journaled = owner.journal !== undefined && id !== undefined
			} catch {
				void runFork(Effect.logWarning("Could not update a visit"))
			}
			changeHistory(
				owner,
				describeVisit(owner.history, { ...page, favicon: keptIcon(page.favicon) }),
				journaled,
			)
		}

		/** The History sheet's page of visits, or the page after one is forgotten, sent to the overlay. */
		const showVisits = (
			command: Extract<ShellCommand, { readonly _tag: "QueryVisits" | "ForgetVisit" }>,
		) => {
			const cur = current()
			const shown = overlays.current()
			if (!Overlay.guards.History(shown) || cur.private || command.profile !== cur.id) return
			const { request, filter } = command
			const journal = cur.journal
			let page: VisitPage
			try {
				if (!journal) throw Error("History unavailable")
				if (command._tag === "ForgetVisit") {
					const removed = journal.remove(command.id)
					cur.history = journal.recent(cur.history)
					if (!tabPersistence.flushHistory(cur)) throw Error("Could not clear the history cache")
					if (removed !== undefined && !cur.history.some((entry) => entry.url === removed))
						changePalette(cur, forgetPicksOf(cur.palette, new Set([removed])))
				}
				page = { profile: cur.id, request, failed: false, ...journal.page(filter) }
			} catch {
				page = { profile: cur.id, request, failed: true, rows: [], total: 0, offset: 0 }
			}
			overlayView.page.send(Channel.visitPage, encodeVisitPage(page))
		}

		const deleteHistoryEntry = (url: string) => {
			const cur = current()
			// The journal forgets the page too, or the next refill of the cache would bring it back.
			let next = forgetPage(cur.history, url)
			if (cur.journal) {
				try {
					cur.journal.forget(url)
					next = cur.journal.recent(cur.history)
				} catch {
					void runFork(Effect.logWarning("Could not forget a page's visits"))
				}
			}
			if (!cur.private) {
				cur.history = next
				tabPersistence.flushHistory(cur)
				publish()
			}
			// Nor is the page boosted for what was typed to reach it, if it is visited again.
			changePalette(cur, forgetPicksOf(cur.palette, new Set([url])))
		}

		const clearBrowsingData = (owner: Profile, data: BrowsingData) => {
			const since = clearedSince(data.range, clock.currentTimeMillisUnsafe())
			if (data.history) {
				if (!owner.private) {
					try {
						if (!owner.journal) throw Error("History unavailable")
						owner.journal.clear(since)
						owner.history = owner.journal.recent(owner.history)
						if (!tabPersistence.flushHistory(owner)) throw Error("History cache unavailable")
					} catch {
						owner.history = forgetHistorySince(owner.history, since)
						tabPersistence.flushHistory(owner)
						void runFork(
							desktop.ask(window, {
								kind: "Warning",
								message: "Browsing history may not be fully cleared",
								detail: "Bark could not update the history database or its cache. Check disk space and try again.",
							}),
						)
					}
				}
				const kept = new Set(owner.history.map(({ url }) => url))
				const gone = new Set(owner.palette.picks.flatMap(({ url }) => (kept.has(url) ? [] : [url])))
				changePalette(
					owner,
					data.range === "AllTime"
						? { ...owner.palette, picks: [] }
						: forgetPicksOf(owner.palette, gone),
				)
				if (data.range === "AllTime") {
					owner.dispatch({ _tag: "ForgetClosed" })
					for (const open of tabs.values()) {
						if (open.profile !== owner) continue
						live(open)?.forgetHistory()
						open.history = null
						open.committed = null
					}
					tabPersistence.changed(owner)
					tabPersistence.save(owner)
				}
			}
			if (data.downloads) downloads.forgetSince(since)
			const clearing = [
				data.cookies ? owner.session.clearSiteData : Effect.void,
				data.cache ? owner.session.clearCache : Effect.void,
			]
			void runFork(
				Effect.all(clearing, { concurrency: "unbounded", discard: true }).pipe(
					Effect.catch((error) => Effect.logWarning("Could not clear browsing data", error)),
					Effect.withSpan("Browser.clearBrowsingData"),
				),
			)
			publish()
		}

		const searchSuggestions = yield* makeSearchSuggestions({
			prefs,
			isPrivate: () => current().private,
			currentOverlay: () => overlays.current(),
			overlayPage: () => overlayView.page,
			runFork,
		})

		chrome.registerHooks({ suggestions: searchSuggestions.stop })
		tabStore.registerHooks({ noteTabSwitch })
		pageLifecycle.registerHooks({ remember, describePage })
		const commands = {
			QueryVisits: showVisits,
			ForgetVisit: showVisits,
			ClearBrowsingData: ({ data }) => clearBrowsingData(current(), data),
			SuggestSearches: ({ text }) => searchSuggestions.suggest(text),
			DeleteHistoryEntry: ({ url }) => deleteHistoryEntry(url),
			RememberPalettePick: ({ typed, pick }) => {
				const cur = current()
				changePalette(
					cur,
					PalettePick.match(pick, {
						Page: ({ url }) => learnPick(cur.palette, typed, url),
						Action: ({ id }) => noteActionUse(cur.palette, id),
					}),
				)
			},
		} satisfies CommandHandlers<
			| "QueryVisits"
			| "ForgetVisit"
			| "ClearBrowsingData"
			| "SuggestSearches"
			| "DeleteHistoryEntry"
			| "RememberPalettePick"
		>
		return { commands, changeHistory }
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
