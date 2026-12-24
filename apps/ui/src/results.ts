/**
 * What the command palette lists for a query, as sections: where the typed text goes, then the open tabs,
 * archived tabs and pages in the profile's history (neither open nor archived) it matches, in that order,
 * with the browser's actions it matches placed above the first of those they match better. Text that
 * plainly names an action puts it above the typed text, so Enter runs it. With nothing typed, or only the
 * active tab's own address, it suggests the other open tabs and a few actions. Pure, so it is tested
 * without a browser.
 */
import {
	runnableExtensions,
	type Action,
	ACTIONS,
	actionAvailable,
	type ActionId,
	actionTitle,
	actionUses,
	type ArchivedTab,
	type BrowserState,
	type Extension,
	type History,
	EMPTY_PALETTE_MEMORY,
	keywordShortcut,
	LEARNED_PICK_BOOST,
	linksIn,
	learnedFor,
	type PaletteMemory,
	paletteModeOf,
	privateOnScreen,
	providerControl,
	recentSwitches,
	asksSuggestionsFor,
	switchesOf,
	resolveInput,
	searchEngineLabel,
	searchUrl,
	type SiteSearch,
	siteSearchUrl,
	splitOf,
	type Tab,
} from "@bark/protocol"
import { Data, Match } from "effect"
import { unopenedSharedFavorites } from "./favorites-grid.ts"
import { fuzzyScore, PREFIX_BONUS, warmFuzzy } from "./fuzzy.ts"
import { dedupeKeys, keptRows, pageKeys } from "./palette-dedupe.ts"
import { rankActionScope, rankTabScope, recencyBoost } from "./palette-ranking.ts"
import type { PaletteScope } from "./palette-scope.ts"
import { titleOf } from "./tabs.ts"

export type PaletteItem = Data.TaggedEnum<{
	/** The typed text is an address: `url` is where it leads. */
	Go: { readonly input: string; readonly url: string }
	/** Several links pasted at once (`linksIn`): they open together, in a new Pinned folder. */
	OpenLinks: { readonly urls: ReadonlyArray<string> }
	/** The typed text is not an address, so it is searched for. */
	Search: { readonly input: string }
	/** The typed text is a keyword of the user's that stands for an address (no `%s`), which Enter opens. */
	Shortcut: { readonly site: SiteSearch; readonly url: string }
	/** What is typed in a site's scope: searched for on that site. */
	SiteSearch: { readonly site: SiteSearch; readonly input: string; readonly url: string }
	SwitchTab: { readonly tab: Tab }
	/** A tab in the profile's Archive, opened again as a Today tab. */
	RestoreTab: { readonly tab: ArchivedTab }
	/** A page the profile visited before. */
	OpenHistory: { readonly entry: History[number] }
	ModProvider: { readonly title: string; readonly id: string; readonly action: "Open" | "Install" }
	ModView: {
		readonly title: string
		readonly id: string
		readonly name: string
		readonly command: string
		readonly keywords: ReadonlyArray<string>
	}
	ModCommand: { readonly title: string; readonly url: string; readonly name: string }
	RunAction: { readonly action: Action; readonly title: string }
	/**
	 * The notice asking before the search engine's suggestions are shown, as what is typed goes to it:
	 * `answer` is what picking the row chooses.
	 */
	SuggestionsNotice: { readonly answer: "On" | "Off"; readonly engine: string }
	/** An installed extension, whose button's action Enter runs, as Arc's "Extension: <name>" row. */
	RunExtension: { readonly extension: Extension }
}>
export const PaletteItem = Data.taggedEnum<PaletteItem>()

export interface PaletteSection {
	readonly title: string
	readonly items: ReadonlyArray<PaletteItem>
}

const MAX_TABS = 6
const MAX_ARCHIVED = 4
const MAX_HISTORY = 6
const MAX_ACTIONS = 8
/** The actions offered before anything is typed, where they apply. */
const SUGGESTED: ReadonlyArray<ActionId> = [
	"CopyUrl",
	"TogglePin",
	"ToggleFavorite",
	"DuplicateTab",
	"Reload",
	"ToggleSidebar",
]

/**
 * Other words an action goes by, so it is found by what it does as well as by its name: `prefs` finds
 * Settings and `inspect` the Developer Tools.
 */
const KEYWORDS = new Map<ActionId, ReadonlyArray<string>>([
	["NewTab", ["create"]],
	["OpenLocation", ["go to"]],
	["CloseTab", ["quit tab"]],
	["ReopenClosedTab", ["undo close", "restore"]],
	["CopyUrl", ["link", "share"]],
	["CopyMarkdownUrl", ["link"]],
	["CopyCleanUrl", ["link", "share", "tracking", "utm"]],
	["Reload", ["refresh"]],
	["ReloadWithoutCache", ["hard refresh", "hard reload"]],
	["ClearCache", ["empty cache", "purge cache"]],
	["ClearCacheAndReload", ["empty cache", "hard refresh", "hard reload"]],
	["StopLoading", ["cancel load"]],
	["ZoomIn", ["bigger", "larger"]],
	["ZoomOut", ["smaller"]],
	["ActualSize", ["reset zoom"]],
	["ViewSource", ["html"]],
	["TakeScreenshot", ["capture"]],
	["TogglePin", ["pin", "unpin"]],
	["ToggleFavorite", ["bookmark", "star", "favorite"]],
	["ClearToday", ["close all", "archive tabs"]],
	// It holds how long Today tabs wait for it, Never among them.
	["ShowArchive", ["closed tabs", "auto archive", "auto-archive", "tabs disappear", "keep tabs"]],
	["ShowHistory", ["history", "visits", "browsing history"]],
	["NewProfile", ["new space", "workspace"]],
	["NextProfile", ["switch space", "switch profile"]],
	["PreviousProfile", ["switch space", "switch profile"]],
	["ToggleSidebar", ["hide sidebar", "show sidebar"]],
	["SwitchAddressBar", ["url bar", "toolbar", "layout", "unified"]],
	["EditTheme", ["color", "appearance", "dark mode"]],
	["ShowDownloads", ["files"]],
	["ShowShortcuts", ["hotkeys", "keybindings"]],
	["SendFeedback", ["bug", "report", "idea", "feature", "request", "suggest", "contact", "support"]],
	["OpenWebsite", ["homepage", "site", "barkbrowser.com"]],
	["OpenSourceCode", ["source code", "repository", "open source"]],
	["OpenInOtherEngine", ["switch engine", "reopen"]],
	["ShowSettings", ["preferences", "prefs", "options", "config"]],
	["ClearBrowsingData", ["delete history", "clear history", "cookies", "cache", "privacy"]],
	["ToggleFullScreen", ["fullscreen"]],
	["PictureInPicture", ["pip"]],
	["ToggleMute", ["mute", "unmute", "silence", "sound", "audio"]],
	["PauseAllMedia", ["stop", "music", "video", "sound", "audio", "mute"]],
	["OpenDevTools", ["devtools", "inspect", "console"]],
	["OpenUiDevTools", ["devtools", "inspect"]],
	["FindInPage", ["search page"]],
	["MakeDefaultBrowser", ["default"]],
	["ImportBookmarks", ["chrome", "firefox", "edge", "brave", "vivaldi", "dia", "chromium", "favorites"]],
	["NewFolder", ["group"]],
	["SplitView", ["split screen"]],
	["SeparateSplit", ["unsplit"]],
	["FlipSplit", ["rotate split", "vertical split", "horizontal split", "stack panes", "orientation"]],
	["ExpandSplitPane", ["maximize pane", "focus pane", "bigger"]],
	["CloseSplitPane", ["close pane"]],
	["CheckForUpdates", ["upgrade", "version"]],
	["RestartToUpdate", ["upgrade", "relaunch"]],
	["AddExtension", ["install extension", "web store", "plugin", "add-on"]],
	[
		"ManageExtensions",
		["manage extensions", "mods", "remove extension", "uninstall", "plugins", "add-ons"],
	],
	["ChangeAppIcon", ["dock icon", "gold", "alternate icon", "customize"]],
])

/** A keyword is a lesser match than the name: one the query begins does not beat a word of a name it does. */
const KEYWORD_PENALTY = PREFIX_BONUS + 2

/**
 * A command goes above the typed text, so Enter runs it, when the query (spaces aside) begins its name,
 * is at least this long and covers at least half the name's letters: `sett` runs Settings…, while `view`
 * still searches rather than open View Page Source.
 */
const PROMOTE_LENGTH = 3

/** Actions that change or close something, which Enter on a plain word must not run in place of a search. */
const NEVER_PROMOTED: ReadonlySet<ActionId> = new Set([
	"CloseTab",
	"ClearToday",
	"ClearCache",
	"ClearCacheAndReload",
	"NewProfile",
	"ToggleFavorite",
	"ToggleAgentControl",
	"MakeDefaultBrowser",
	"RestartToUpdate",
	"SeparateSplit",
	"CloseSplitPane",
])

interface Ranked<A> {
	readonly item: A
	readonly score: number
}

/** The items that match with their scores, best first; items that match equally keep their order. */
const ranked = <A>(items: ReadonlyArray<A>, score: (item: A) => number | null): Array<Ranked<A>> =>
	items
		.flatMap((item) => {
			const scored = score(item)
			return scored === null ? [] : [{ item, score: scored }]
		})
		.toSorted((a, b) => b.score - a.score)

/** The items that match, best first; items that match equally keep their order. */
const rank = <A>(items: ReadonlyArray<A>, score: (item: A) => number | null): Array<A> =>
	ranked(items, score).map(({ item }) => item)

const best = (...scores: ReadonlyArray<number | null>) => {
	const matched = scores.filter((score) => score !== null)
	return matched.length === 0 ? null : Math.max(...matched)
}

/** An address as the palette matches it: without its scheme and `www.`. */
const bareUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "")

/** A web address as a completion reads it: its host and what follows it, lowercased where it is compared. */
interface Address {
	/** Its scheme and host, as written: the site's front page, without its slash. */
	readonly site: string
	readonly host: string
	/** The page without its scheme, `www.` and a lone trailing slash, and that lowercased. */
	readonly page: string
	readonly lowerPage: string
}

/**
 * What `read` makes of each page's address, kept while the page is in the state or the history: every key
 * typed asks it of every page.
 */
const keptByPage = <A>(read: (url: string) => A) => {
	const kept = new WeakMap<object, { readonly url: string; readonly value: A }>()
	return (page: { readonly url: string }): A => {
		const known = kept.get(page)
		if (known !== undefined && known.url === page.url) return known.value
		const value = read(page.url)
		kept.set(page, { url: page.url, value })
		return value
	}
}

const bareUrlOf = keptByPage(bareUrl)

const addressOf = keptByPage((url): Address | null => {
	const match = /^(https?:\/\/)(?:www\.)?([^/?#]+)(.*)$/i.exec(url)
	if (match === null) return null
	const [, scheme = "", written = "", rest = ""] = match
	const host = written.toLowerCase()
	const page = `${host}${rest === "/" ? "" : rest}`
	return { site: `${scheme}${written}`, host, page, lowerPage: page.toLowerCase() }
})

/**
 * What the typed text completes to inline, as in Chrome and Arc: the address it starts that was visited
 * most, as `text` (the typed text, as typed, and the rest) and the `url` it goes to. Text without a `/`
 * completes to a site, whose visits are those of all its pages; text with one, to a page. Between equals
 * the one visited last wins. Text with a space, or that names its scheme, completes to nothing.
 */
export interface Completion {
	readonly text: string
	readonly url: string
}

export const inlineCompletion = (
	history: History,
	tabs: ReadonlyArray<{ readonly url: string }>,
	query: string,
): Completion | null => {
	if (query === "" || /\s/.test(query) || /^[a-z][a-z0-9+.-]*:\/\//i.test(query)) return null
	const typed = query.toLowerCase().replace(/^www\./, "")
	const site = !typed.includes("/")
	const candidates = new Map<string, { url: string; visits: number; lastVisit: number }>()
	const consider = (page: { readonly url: string }, visits: number, lastVisit: number) => {
		const address = addressOf(page)
		if (address === null) return
		// A site completes to its front page; a page, to itself, without a lone trailing slash.
		const lower = site ? address.host : address.lowerPage
		if (!lower.startsWith(typed) || lower === typed) return
		const bare = site ? address.host : address.page
		const before = candidates.get(bare)
		candidates.set(bare, {
			url: site ? `${address.site}/` : page.url,
			visits: (before?.visits ?? 0) + visits,
			lastVisit: Math.max(before?.lastVisit ?? 0, lastVisit),
		})
	}
	for (const entry of history) consider(entry, entry.visits ?? 1, entry.lastVisit)
	// An open tab counts as a visit, the history aside: it may be on a page the history has not kept.
	for (const tab of tabs) consider(tab, 1, 0)
	let chosen: { bare: string; url: string; visits: number; lastVisit: number } | null = null
	for (const [bare, candidate] of candidates) {
		if (
			chosen === null ||
			candidate.visits > chosen.visits ||
			(candidate.visits === chosen.visits && candidate.lastVisit > chosen.lastVisit)
		) {
			chosen = { bare, ...candidate }
		}
	}
	if (chosen === null) return null
	// What was typed past `www.` is kept as typed; only the rest is added.
	return { text: query + chosen.bare.slice(typed.length), url: chosen.url }
}

const section = (title: string, items: ReadonlyArray<PaletteItem>): Array<PaletteSection> =>
	items.length === 0 ? [] : [{ title, items }]

/**
 * The archived tabs that match the query, by title or address, best first; with nothing typed, all of
 * them, newest first. The Archive lists these, and the palette the first few.
 */
export const archiveMatches = (tabs: ReadonlyArray<ArchivedTab>, query: string): Array<ArchivedTab> => {
	const text = query.trim()
	return text === ""
		? [...tabs]
		: rank(tabs, (tab) => best(fuzzyScore(text, titleOf(tab)), fuzzyScore(text, bareUrl(tab.url))))
}

/** What the palette knows besides the browser, the history and the query. */
export interface PaletteContext {
	/** Now, in ms since the epoch, which pages visited lately rise by; `null` to rank by the text alone. */
	readonly now: number | null
	/** What the palette is narrowed to, or `null` for everything. */
	readonly scope: PaletteScope | null
	/** The user's site searches and shortcuts, which their keywords name. */
	readonly keywords: ReadonlyArray<SiteSearch>
	/** What the palette learned of the profile: the page picked for a text, tabs switched to, actions run. */
	readonly memory: PaletteMemory
	/** The search engine's suggestions for the text, while the user has them on. */
	readonly suggestions?: ReadonlyArray<string>
}

const UNSCOPED: PaletteContext = { now: null, scope: null, keywords: [], memory: EMPTY_PALETTE_MEMORY }

/** What switching to a tab lately adds to it, for each switch in the last week. */
const SWITCH_BOOST = 3

/** What each run of a command from the palette adds to it, up to `USES_COUNTED` runs. */
const USE_BOOST = 2
const USES_COUNTED = 10

/** How often a command was run from the palette; extensions are not counted. */
const usesOf = (memory: PaletteMemory, item: Command) =>
	item._tag === "RunAction" ? actionUses(memory, item.action.id) : 0

/** The texts a page is matched on: its title, or its address without one, and its bare address. */
const pageTexts = (page: { readonly title: string; readonly url: string }) =>
	[page.title === "" ? page.url : page.title, bareUrlOf(page)] as const

/**
 * `next` with each page that is as it was in `last` the very object it was: what is worked out of a page's
 * address is kept by the object, and every page visited sends the whole history anew.
 */
export const keptPages = (last: History, next: History): History => {
	if (last.length === 0) return next
	const known = new Map(last.map((entry) => [entry.url, entry]))
	return next.map((entry) => {
		const was = known.get(entry.url)
		return was !== undefined &&
			was.title === entry.title &&
			was.favicon === entry.favicon &&
			was.lastVisit === entry.lastVisit &&
			was.visits === entry.visits
			? was
			: entry
	})
}

/** Prepares the history's texts and keys before the first key typed (`warmFuzzy`, `pageKeys`). */
export const warmHistory = (history: ReadonlyArray<{ readonly title: string; readonly url: string }>) => {
	warmFuzzy(history.flatMap(pageTexts))
	for (const entry of history) {
		pageKeys(entry)
		addressOf(entry)
	}
}

/** The tab's or page's title or address, as well as the text matches either. */
const pageScore = (text: string, page: { readonly title: string; readonly url: string }) => {
	const [title, address] = pageTexts(page)
	return best(fuzzyScore(text, title), fuzzyScore(text, address))
}

/** How long ago `at` was, or `null` without a clock or a time; 0 is a tab not seen since launch. */
const ageOf = (now: number | null, at: number | undefined) =>
	now === null || at === undefined || at === 0 ? null : Math.max(0, now - at)

/** Actions that only open the palette it is already in: Arc's Actions scope leaves them out. */
const REOPENS_THE_PALETTE: ReadonlySet<ActionId> = new Set(["NewTab", "OpenLocation"])

/** The palette narrowed to one scope: this profile's tabs, the actions, or a site's search. */
const scopedSections = (
	text: string,
	scope: PaletteScope,
	others: ReadonlyArray<Tab>,
	actions: ReadonlyArray<Extract<PaletteItem, { _tag: "RunAction" }>>,
	extensions: ReadonlyArray<Extract<PaletteItem, { _tag: "RunExtension" }>>,
	memory: PaletteMemory,
): Array<PaletteSection> =>
	Match.valueTags(scope, {
		Tabs: () =>
			section(
				"Open Tabs",
				rankTabScope(
					others.map((tab) => ({
						item: tab,
						score: text === "" ? 0 : pageScore(text, { title: titleOf(tab), url: tab.url }),
						// 0 is a Favorite or Pinned tab not seen since launch.
						lastShown: tab.lastShown === undefined || tab.lastShown === 0 ? null : tab.lastShown,
					})),
					text !== "",
				).map((tab) => PaletteItem.SwitchTab({ tab })),
			),
		Actions: () =>
			section(
				"Actions",
				rankActionScope(
					[
						...actions.filter(({ action }) => !REOPENS_THE_PALETTE.has(action.id)),
						...extensions,
					].map((item) => ({ item, score: nameScore(text, item), uses: usesOf(memory, item) })),
					text !== "",
				),
			),
		Site: ({ site }) =>
			text === ""
				? []
				: section(site.name, [
						PaletteItem.SiteSearch({ site, input: text, url: siteSearchUrl(site, text) }),
					]),
	})

type Command = Extract<PaletteItem, { _tag: "RunAction" | "RunExtension" }>

/** How well the text names a command: by its title, its plain name or, less well, a word it goes by. */
const nameScore: (text: string, item: Command) => number | null = (text, item) => {
	if (text === "") return 0
	if (item._tag === "RunExtension") {
		return best(fuzzyScore(text, item.extension.name), fuzzyScore(text, extensionTitle(item.extension)))
	}
	const keyword = best(...(KEYWORDS.get(item.action.id) ?? []).map((each) => fuzzyScore(text, each)))
	return best(
		fuzzyScore(text, item.title),
		fuzzyScore(text, item.action.title),
		keyword === null ? null : keyword - KEYWORD_PENALTY,
	)
}

/** An extension's row, as Arc words it. */
export const extensionTitle = (extension: Extension): string => `Extension: ${extension.name}`

export const paletteSections = (
	browser: BrowserState,
	history: History,
	query: string,
	completion: Completion | null = null,
	context: PaletteContext = UNSCOPED,
): Array<PaletteSection> => {
	const text = query.trim()
	// Opening beside the page (⌃⇧=), the tabs are those that can join it, and actions have no place.
	const splitting = paletteModeOf(browser) === "Split"
	const onScreen = splitOf(browser.splits, browser.activeTabId)?.tabs ?? [browser.activeTabId]
	const shared = splitting ? [] : unopenedSharedFavorites(browser)
	const others = [
		...browser.tabs.filter((tab) =>
			splitting
				? tab.zone !== "Favorite" && !onScreen.includes(tab.id)
				: tab.id !== browser.activeTabId,
		),
		...shared,
	]
	const actions = splitting
		? []
		: ACTIONS.filter((action) => actionAvailable(action.id, browser)).map((action) =>
				PaletteItem.RunAction({ action, title: actionTitle(action, browser) }),
			)
	// Extensions run as actions do, so they too have no place beside the page.
	const extensions = splitting
		? []
		: runnableExtensions(browser).map((extension) => PaletteItem.RunExtension({ extension }))
	if (context.scope !== null) {
		return scopedSections(text, context.scope, others, actions, extensions, context.memory)
	}
	const suggestions = [
		...section(
			"Open Tabs",
			others.slice(0, MAX_TABS).map((tab) => PaletteItem.SwitchTab({ tab })),
		),
		...section(
			"Suggestions",
			SUGGESTED.flatMap((id) => actions.filter((item) => item.action.id === id)),
		),
	]
	if (text === "") return suggestions
	const current = browser.tabs.find((tab) => tab.id === browser.activeTabId)
	// Cmd+L starts on the active tab's own address: until it is edited, the suggestions follow it.
	if (text === current?.url) {
		return [{ title: "Go to", items: [PaletteItem.Go({ input: text, url: text })] }, ...suggestions]
	}
	// Several links pasted at once open together in a folder, as in Arc; beside the page, one at a time.
	const links = splitting ? [] : linksIn(text)
	if (links.length > 1) return [{ title: "Links", items: [PaletteItem.OpenLinks({ urls: links })] }]
	const url = resolveInput(text, browser.searchEngine)
	const lately = (at: number | undefined) => recencyBoost(ageOf(context.now, at))
	const lifted = (score: number | null, at: number | undefined) =>
		score === null ? null : score + lately(at)
	// The page picked for this text before ranks first for it, as in Arc, matched or not; it is the page
	// the text stands for.
	const learned = learnedFor(context.memory, text)
	const taught = (url: string, score: number | null) =>
		url === learned ? (score ?? 0) + LEARNED_PICK_BOOST : score
	// A tab switched to often in the last week rises a little.
	const switched = (tab: Tab, score: number | null) =>
		score === null || context.now === null
			? score
			: score + recentSwitches(switchesOf(context.memory, tab.id), context.now) * SWITCH_BOOST
	// Every open tab, the active one too, keeps its page's row from the Archive and the history, so Enter
	// switches to it; one the text does not match still takes the row of its page that the text does.
	const offered = new Set(others.map((tab) => tab.id))
	const open = [
		...browser.tabs.filter((tab) => offered.has(tab.id) || tab.id === browser.activeTabId),
		...shared,
	]
	// An archived tab comes back as a tab of its own, not beside the page.
	const archive = splitting ? [] : browser.archive.tabs
	const rows = [
		// Each open tab is a row of its own. The active tab, which is not listed, keeps its own page from the
		// Archive and the history, by its address alone: another document of the same title is another
		// page. Pages are matched on their own titles: an untitled tab's address or a name the user gave is
		// no title.
		...open.map((tab) => ({
			keys: offered.has(tab.id) ? pageKeys(tab) : dedupeKeys(tab.url, ""),
			score:
				taught(
					tab.url,
					switched(
						tab,
						lifted(pageScore(text, { title: titleOf(tab), url: tab.url }), tab.lastShown),
					),
				) ?? -Infinity,
			priority: offered.has(tab.id) ? 3 : 2,
			tab: true,
		})),
		...archive.map((tab) => ({
			keys: pageKeys(tab),
			score: taught(tab.url, pageScore(text, { title: titleOf(tab), url: tab.url })) ?? -Infinity,
			priority: 1,
		})),
		...history.map((entry) => ({
			keys: pageKeys(entry),
			score: taught(entry.url, lifted(pageScore(text, entry), entry.lastVisit)) ?? -Infinity,
			priority: 0,
		})),
	]
	const tabs: Array<Ranked<Tab>> = []
	const archived: Array<Ranked<ArchivedTab>> = []
	const visited: Array<Ranked<History[number]>> = []
	for (const { index, score } of keptRows(rows)) {
		if (score === -Infinity) continue
		const tab = open[index]
		if (tab !== undefined) {
			if (offered.has(tab.id)) tabs.push({ item: tab, score })
			continue
		}
		const archivedTab = archive[index - open.length]
		if (archivedTab !== undefined) {
			archived.push({ item: archivedTab, score })
			continue
		}
		const entry = history[index - open.length - archive.length]
		if (entry !== undefined) visited.push({ item: entry, score })
	}
	const byScore = <A>(a: Ranked<A>, b: Ranked<A>) => b.score - a.score
	tabs.sort(byScore)
	archived.sort(byScore)
	visited.sort(byScore)
	// A command run often from the palette rises a little, capped so a habit cannot bury a name typed out.
	const matched: Array<Ranked<Command>> = ranked<Command>([...actions, ...extensions], (item) => {
		const score = nameScore(text, item)
		return score === null
			? null
			: score + Math.min(usesOf(context.memory, item), USES_COUNTED) * USE_BOOST
	})
	const shortcut = keywordShortcut(text, context.keywords)
	const typed =
		shortcut !== null
			? PaletteItem.Shortcut({ site: shortcut, url: shortcut.template.trim() })
			: url === searchUrl(browser.searchEngine, text)
				? PaletteItem.Search({ input: text })
				: PaletteItem.Go({ input: text, url })
	// The completion goes first, as Enter takes it; what was typed alone, below it.
	const goTo: PaletteSection =
		completion === null
			? { title: typed._tag === "Search" ? "Search" : "Go to", items: [typed] }
			: {
					title: "Go to",
					items: [PaletteItem.Go({ input: completion.text, url: completion.url }), typed],
				}
	// The engine's suggestions go last, below what Bark has of its own; until the user answers, the notice
	// asking for them stands in their place.
	const engineSuggestions =
		// Only for what would be sent: a search, on an engine that suggests, never on Private or beside the
		// page (`asksSuggestionsFor`).
		splitting ||
		typed._tag !== "Search" ||
		privateOnScreen(browser) ||
		!asksSuggestionsFor(text, browser.searchEngine, context.keywords)
			? []
			: section(
					"Search suggestions",
					Match.value(browser.searchSuggestions).pipe(
						Match.when("On", () =>
							(context.suggestions ?? [])
								.filter((each) => each.toLowerCase() !== text.toLowerCase())
								.map((input) => PaletteItem.Search({ input })),
						),
						Match.when("Ask", () =>
							(["On", "Off"] as const).map((answer) =>
								PaletteItem.SuggestionsNotice({
									answer,
									engine: searchEngineLabel(browser.searchEngine),
								}),
							),
						),
						Match.when("Off", () => []),
						Match.exhaustive,
					),
				)
	const learnedFirst = (sections: Array<PaletteSection>) => [
		// What was typed as an address or a shortcut keeps Return, as a completion does.
		...withLearnedFirst(sections, learned, completion !== null || typed._tag !== "Search"),
		...engineSuggestions,
	]
	// A mod can never take Enter away from a search or a built-in action.
	const modLinks = splitting
		? []
		: ranked(
				browser.mods.flatMap<
					Extract<PaletteItem, { _tag: "ModCommand" | "ModProvider" | "ModView" }>
				>((mod) => {
					if (!mod.enabled || mod.hidden?.includes("commands")) return []
					const control = providerControl(mod)
					if (control?.action)
						return [
							PaletteItem.ModProvider({
								id: mod.manifest.id,
								title: control.title,
								action: control.action,
							}),
						]
					return [
						...(mod.manifest.ui?.commands ?? []).map((entry) =>
							PaletteItem.ModView({
								id: mod.manifest.id,
								name: mod.manifest.name,
								command: entry.id,
								title: entry.title,
								keywords: entry.keywords ?? [],
							}),
						),
						...(mod.manifest.commands ?? []).map((command) =>
							PaletteItem.ModCommand({ ...command, name: mod.manifest.name }),
						),
					]
				}),
				(item) =>
					fuzzyScore(
						text,
						item._tag === "ModView"
							? [item.title, item.name, ...item.keywords].join(" ")
							: item.title,
					),
			)
	const pages = [
		...section(
			"Bark mods",
			modLinks.slice(0, MAX_ACTIONS).map(({ item }) => item),
		).map((each) => ({ top: modLinks[0]?.score ?? 0, section: each })),
		...section(
			"Open Tabs",
			tabs.slice(0, MAX_TABS).map(({ item }) => PaletteItem.SwitchTab({ tab: item })),
		).map((each) => ({ top: tabs[0]?.score ?? 0, section: each })),
		...section(
			"Archive",
			archived.slice(0, MAX_ARCHIVED).map(({ item }) => PaletteItem.RestoreTab({ tab: item })),
		).map((each) => ({ top: archived[0]?.score ?? 0, section: each })),
		...section(
			"History",
			visited.slice(0, MAX_HISTORY).map(({ item }) => PaletteItem.OpenHistory({ entry: item })),
		).map((each) => ({ top: visited[0]?.score ?? 0, section: each })),
	]
	const commands = section(
		"Commands",
		matched.slice(0, MAX_ACTIONS).map(({ item }) => item),
	)
	// Typed text that plainly names a command runs it on Enter, unless it is or completes to an address.
	const top = matched[0]?.item
	if (
		top !== undefined &&
		top._tag === "RunAction" &&
		typed._tag === "Search" &&
		completion === null &&
		inlineCompletion(history, browser.tabs, text) === null &&
		!NEVER_PROMOTED.has(top.action.id) &&
		namesCommand(text, top.title)
	) {
		return learnedFirst([...commands, goTo, ...pages.map(({ section: each }) => each)])
	}
	// The pages keep their order, so a section does not jump about under the highlight as more is typed;
	// the commands go above the first that matches less well, ahead of pages that barely match.
	const commandScore = matched[0]?.score ?? -Infinity
	const before = pages.findIndex(({ top: score }) => score < commandScore)
	const at = before === -1 ? pages.length : before
	return learnedFirst([
		goTo,
		...pages.slice(0, at).map(({ section: each }) => each),
		...commands,
		...pages.slice(at).map(({ section: each }) => each),
	])
}

/** The address a page row opens, or `null` for another row. */
const pageUrl = (item: PaletteItem): string | null =>
	item._tag === "SwitchTab" || item._tag === "RestoreTab"
		? item.tab.url
		: item._tag === "OpenHistory"
			? item.entry.url
			: null

/**
 * The sections with the one the page learned for the text heads moved to the top, so Enter opens it, as in
 * Arc. An inline completion or a keyword's shortcut keeps Enter, as either is what the text plainly says.
 */
const withLearnedFirst = (
	sections: Array<PaletteSection>,
	learned: string | undefined,
	keepsEnter: boolean,
): Array<PaletteSection> => {
	if (learned === undefined || keepsEnter) return sections
	const at = sections.findIndex(({ items }) => items[0] !== undefined && pageUrl(items[0]) === learned)
	const head = sections[at]
	return at <= 0 || head === undefined
		? sections
		: [head, ...sections.slice(0, at), ...sections.slice(at + 1)]
}

/** Whether the query, spaces aside, begins the name and covers at least half its letters. */
const namesCommand = (query: string, name: string) => {
	const wanted = query.toLowerCase().replaceAll(/\s+/g, "")
	const letters = name.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, "")
	return (
		wanted.length >= PROMOTE_LENGTH && letters.startsWith(wanted) && wanted.length * 2 >= letters.length
	)
}
