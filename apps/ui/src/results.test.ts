import {
	type ArchivedTab,
	type HistoryEntry,
	ArchivedTabId,
	type BrowserState,
	DEFAULT_PROFILE_ID,
	DEFAULT_THEME_ID,
	EMPTY_PALETTE_MEMORY,
	MAX_HISTORY,
	ONE_PASSWORD_MOD,
	PRESET_THEMES,
	ProfileId,
	SplitId,
	type Tab,
	TabId,
} from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { fuzzyTextsWorked } from "./fuzzy.ts"
import { PaletteScope } from "./palette-scope.ts"
import {
	archiveMatches,
	extensionTitle,
	inlineCompletion,
	keptPages,
	PaletteItem,
	paletteSections,
	warmHistory,
} from "./results.ts"

const tab = (id: string, title: string, url: string): Tab => ({
	id: TabId.make(id),
	url,
	title,
	zone: "Today",
	folder: null,
	favicon: null,
	tint: null,
	color: null,
	loading: false,
	canGoBack: false,
	canGoForward: false,
	audible: false,
	muted: false,
	problem: null,
	waking: false,
	asleep: false,
	snapshot: null,
	certificateError: false,
	name: null,
	pin: null,
	away: false,
})

const tabs = [
	tab("1", "Effect UI", "https://github.com/Effect-TS/ui"),
	tab("2", "Hacker News", "https://news.ycombinator.com/"),
	tab("3", "Arc Browser", "https://arc.net/"),
]

const browser: BrowserState = {
	profiles: [
		{
			id: DEFAULT_PROFILE_ID,
			name: "Personal",
			themeId: DEFAULT_THEME_ID,
			icon: { _tag: "Glyph", name: "home" },
			tabs,
			activeTabId: TabId.make("1"),
			private: false,
			pinnedCollapsed: false,
		},
	],
	activeProfileId: DEFAULT_PROFILE_ID,
	tabs,
	activeTabId: TabId.make("1"),
	extensions: [],
	extensionInstall: null,
	sidebarVisible: true,
	sidebarFloating: false,
	sidebarFloats: true,
	extensionPopupShown: false,
	pageSquare: false,
	pageFullScreen: false,
	windowKey: true,
	sidebarWidth: 260,
	addressBar: "TopBar",
	overlay: { _tag: "Palette", mode: "NewTab" },
	site: null,
	prompt: null,
	signIn: null,
	arcImport: null,
	chromiumImport: null,
	themes: PRESET_THEMES,
	themeId: DEFAULT_THEME_ID,
	appearance: "Light",
	downloads: [],
	groups: [],
	mods: [],
	liveFolders: [],
	archive: { after: "12Hours", littleAfter: "6Hours", tabs: [] },
	closedTabs: 0,
	folders: [],
	renamingFolder: null,
	renamingTab: null,
	splits: [],
	agent: { enabled: true, clients: 0, driving: [] },
	nowPlaying: [],
	peek: null,
	linkPreview: null,
	sidePanel: null,
	menu: null,
	littleArcs: [],
	defaultBrowser: true,
	defaultBrowserRoute: "Direct",
	usageSharing: true,
	usageAsked: true,
	contentBlocking: { enabled: true, rules: 0, subscriptions: [], updating: false },
	update: { version: "1.0.0", status: { _tag: "Idle" }, manual: false },
	toast: null,
	platform: "darwin",
	revealLabel: "Show in Finder",
	windowButtons: "System",
	windowOpacity: 1,
	windowTranslucency: "Live",
	confirmQuit: true,
	shareFavorites: false,
	memorySaver: "Balanced",
	betaUpdates: false,
	updatedCard: null,
	searchEngine: { _tag: "Google" },
	siteSearches: [],
	linkRouting: { routes: [], fallback: { _tag: "LittleArc" } },
	searchSuggestions: "Ask",
	appIcon: "Default",
	keyBindings: { keys: {}, priorities: {} },
	recordingShortcut: null,
	darkenInDarkAppearance: true,
}

const archived = (id: string, title: string, url: string): ArchivedTab => ({
	id: ArchivedTabId.make(id),
	url,
	title,
	favicon: null,
	archivedAt: 0,
	reason: "Archived",
})

const label = (item: PaletteItem) =>
	PaletteItem.$match(item, {
		Go: ({ input }) => input,
		OpenLinks: ({ urls }) => `${urls.length} links`,
		Search: ({ input }) => input,
		SwitchTab: ({ tab }) => tab.title,
		RestoreTab: ({ tab }) => tab.title,
		OpenHistory: ({ entry }) => entry.title,
		ModProvider: ({ title }) => title,
		ModView: ({ title }) => title,
		ModCommand: ({ title }) => title,
		RunAction: ({ title }) => title,
		Shortcut: ({ site }) => site.name,
		SiteSearch: ({ input }) => input,
		RunExtension: ({ extension }) => extensionTitle(extension),
		SuggestionsNotice: ({ answer }) => `Suggestions ${answer}`,
	})

const labels = (query: string, title: string, state: BrowserState = browser) =>
	paletteSections(state, [], query)
		.filter((section) => section.title === title)
		.flatMap((section) => section.items.map(label))

describe("paletteSections", () => {
	it("suggests the other open tabs and some actions before anything is typed", () => {
		const sections = paletteSections(browser, [], "")
		expect(sections.map((section) => section.title)).toEqual(["Open Tabs", "Suggestions"])
		expect(labels("", "Open Tabs")).toEqual(["Hacker News", "Arc Browser"])
		expect(labels("", "Suggestions")).toContain("Copy URL")
	})

	it("keeps the suggestions under the active tab's own address", () => {
		const titles = paletteSections(browser, [], "https://github.com/Effect-TS/ui").map(
			(each) => each.title,
		)
		expect(titles).toEqual(["Go to", "Open Tabs", "Suggestions"])
	})

	it("puts where the typed text goes first: an address as it resolves", () => {
		const first = paletteSections(browser, [], " example.com ")[0]?.items[0]
		expect(first).toMatchObject({ _tag: "Go", input: "example.com", url: "https://example.com" })
	})

	it("searches for text that is not an address", () => {
		const first = paletteSections(browser, [], "effect ui docs")[0]?.items[0]
		expect(first).toMatchObject({ _tag: "Search", input: "effect ui docs" })
	})

	it("searches with the engine chosen, and never runs script typed as an address", () => {
		const ddg: BrowserState = { ...browser, searchEngine: { _tag: "DuckDuckGo" } }
		expect(paletteSections(ddg, [], "effect ui docs")[0]?.items[0]).toMatchObject({ _tag: "Search" })
		expect(paletteSections(ddg, [], "javascript:alert(1)")[0]?.items[0]).toMatchObject({
			_tag: "Search",
			input: "javascript:alert(1)",
		})
	})

	it("matches open tabs by title and by URL, leaving out the active one", () => {
		expect(labels("hn", "Open Tabs")).toEqual(["Hacker News"])
		expect(labels("ycomb", "Open Tabs")).toEqual(["Hacker News"])
		expect(labels("effect", "Open Tabs")).toEqual([])
	})

	it("matches actions by name, with the name that fits the active tab", () => {
		expect(labels("pin", "Commands")[0]).toBe("Pin Tab")
		expect(labels("copy", "Commands")[0]).toBe("Copy URL")
	})

	it("finds actions by what they do as well as by name", () => {
		expect(labels("prefs", "Commands")[0]).toBe("Settings…")
		expect(labels("inspect", "Commands")[0]).toBe("Developer Tools")
		// The Archive has the setting that keeps Today tabs from ever going there (feedback#17).
		for (const query of ["auto archive", "auto-archive", "tabs disappear", "keep tabs"])
			expect(labels(query, "Commands")[0]).toBe("Archive")
		// The import names bookmarks outright, so it comes first; a Favorite is what Bark calls one.
		expect(labels("bookmark", "Commands").slice(0, 2)).toEqual([
			"Import Bookmarks and History…",
			"Add to Favorites",
		])
	})

	it("puts a command the text plainly names above searching for it", () => {
		const sections = paletteSections(browser, [], "settings")
		expect(sections.map((section) => section.title).slice(0, 2)).toEqual(["Commands", "Search"])
		expect(label(sections[0]?.items[0] ?? PaletteItem.Search({ input: "" }))).toBe("Settings…")
		expect(paletteSections(browser, [], "se")[0]?.title).toBe("Search")
		expect(paletteSections(browser, [], "example.com")[0]?.title).toBe("Go to")
	})

	it("still searches for a word that only begins part of a command, or one that closes something", () => {
		for (const query of ["video", "close", "space", "today", "browser", "view", "history", "g o"]) {
			expect(paletteSections(browser, [], query)[0]?.title).toBe("Search")
		}
	})

	it("does not run a command in place of a page the text completes to", () => {
		const visit = { url: "https://zoom.us/", title: "Zoom", favicon: null, lastVisit: 0 }
		expect(paletteSections(browser, [visit], "zoom")[0]?.title).toBe("Search")
		expect(paletteSections(browser, [], "zoom")[0]?.title).toBe("Commands")
	})

	it("ranks a name above a keyword the query begins", () => {
		expect(labels("side", "Commands")[0]).toBe("Toggle Sidebar")
		expect(labels("url", "Commands")[0]).toBe("Copy URL")
	})

	it("puts commands that fit above pages that barely match, and pages first when they match as well", () => {
		const visit = (url: string, title: string) => ({ url, title, favicon: null, lastVisit: 0 })
		const pages = [
			visit("https://example.com/s/e/t", "Some Example Text"),
			visit("https://blog.dev/sidebar-tips", "Tips for a toggled sidebar layout"),
		]
		const titles = paletteSections(browser, pages, "sidebar").map((section) => section.title)
		expect(titles.indexOf("Commands")).toBeLessThan(titles.indexOf("History"))
		const zoom = [visit("https://zoom.us/", "Zoom")]
		const zoomTitles = paletteSections(browser, zoom, "zoom").map((section) => section.title)
		expect(zoomTitles.indexOf("History")).toBeLessThan(zoomTitles.indexOf("Commands"))
	})

	it("offers only the tabs that can join the split when opening beside the page", () => {
		const splitting: BrowserState = {
			...browser,
			tabs: [...tabs, { ...tab("4", "Favorite", "https://example.com/"), zone: "Favorite" }],
			overlay: { _tag: "Palette", mode: "Split" },
			splits: [
				{
					id: SplitId.make("s"),
					tabs: [TabId.make("1"), TabId.make("2")],
					sizes: [0.5, 0.5],
					orientation: "Horizontal" as const,
				},
			],
		}
		const sections = paletteSections(splitting, [], "")
		expect(sections.map((section) => section.title)).toEqual(["Open Tabs"])
		expect(sections.flatMap((section) => section.items.map(label))).toEqual(["Arc Browser"])
		expect(paletteSections(splitting, [], "copy").map((section) => section.title)).toEqual(["Search"])
	})

	it("leaves out actions that cannot run now", () => {
		expect(labels("back", "Commands")).not.toContain("Back")
		const withHistory = { ...browser, tabs: tabs.map((each) => ({ ...each, canGoBack: true })) }
		const titles = paletteSections(withHistory, [], "back").flatMap((section) => section.items.map(label))
		expect(titles).toContain("Back")
	})

	it("finds pages the profile visited before under the open tabs, but not those a tab is on", () => {
		const visit = (url: string, title: string) => ({ url, title, favicon: null, lastVisit: 0 })
		const withHistory = [
			visit("https://arc.net/max", "Arc Max"),
			visit("https://arc.net/", "Arc Browser"),
			visit("https://effect.website/docs", "Effect Documentation"),
		]
		const titled = (query: string, title: string) =>
			paletteSections(browser, withHistory, query)
				.filter((section) => section.title === title)
				.flatMap((section) => section.items.map(label))
		const titles = paletteSections(browser, withHistory, "arc").map((section) => section.title)
		expect(titles.indexOf("Open Tabs")).toBeLessThan(titles.indexOf("History"))
		expect(titled("arc", "Open Tabs")).toContain("Arc Browser")
		expect(titled("arc", "History")).toEqual(["Arc Max"])
		expect(titled("docs", "History")).toEqual(["Effect Documentation"])
		expect(titled("", "History")).toEqual([])
	})

	// promise: feedback#1
	it("finds the best pages of a full history as each letter is typed", () => {
		const full: Array<HistoryEntry> = Array.from({ length: 1000 }, (_, at) => ({
			url: `https://example.com/page/${at}`,
			title: `Unrelated page ${at}`,
			favicon: null,
			lastVisit: at,
		}))
		full.splice(500, 0, {
			url: "https://github.com/pulls",
			title: "Pull requests",
			favicon: null,
			lastVisit: 0,
		})
		const pages = (query: string) =>
			paletteSections(browser, full, query)
				.filter((section) => section.title === "History")
				.flatMap((section) => section.items.map(label))
		expect(pages("p")).toHaveLength(6)
		for (const query of ["pu", "pul", "pull", "pull r", "pull req"]) {
			expect(pages(query)).toEqual(["Pull requests"])
		}
		expect(pages("pullz")).toEqual([])
		expect(pages("page 999")[0]).toBe("Unrelated page 999")
	})
})

describe("archived tabs in the palette", () => {
	const withArchive: BrowserState = {
		...browser,
		archive: {
			after: "12Hours",
			littleAfter: "6Hours",
			tabs: [
				archived("a", "Effect Docs", "https://effect.website/docs"),
				archived("b", "Arc Browser", "https://arc.net/"),
			],
		},
	}

	it("lists the archived tabs that match, under their own heading", () => {
		expect(labels("docs", "Archive", withArchive)).toEqual(["Effect Docs"])
		expect(labels("effect.website", "Archive", withArchive)).toEqual(["Effect Docs"])
	})

	it("leaves out an archived tab whose address is open again", () => {
		expect(labels("arc", "Archive", withArchive)).toEqual([])
	})

	it("offers none before anything is typed", () => {
		expect(paletteSections(withArchive, [], "").map((section) => section.title)).not.toContain("Archive")
	})
})

describe("archiveMatches", () => {
	const tabs = [
		archived("a", "Effect Docs", "https://effect.website/docs"),
		archived("b", "", "https://news.ycombinator.com/"),
	]

	it("lists every tab, as it is ordered, with nothing typed", () => {
		expect(archiveMatches(tabs, "  ").map((tab) => tab.id)).toEqual(["a", "b"])
	})

	it("matches by title, or by address for a tab without one", () => {
		expect(archiveMatches(tabs, "effect").map((tab) => tab.id)).toEqual(["a"])
		expect(archiveMatches(tabs, "ycomb").map((tab) => tab.id)).toEqual(["b"])
	})
})

describe("inlineCompletion", () => {
	const visit = (url: string, visits: number, lastVisit = 0): HistoryEntry => ({
		url,
		title: "",
		favicon: null,
		lastVisit,
		visits,
	})
	const history = [
		visit("https://dash.cloudflare.com/login", 3, 5),
		visit("https://dash.cloudflare.com/abc/workers", 4, 4),
		visit("https://www.dashlane.com/", 5, 3),
		visit("https://github.com/Effect-TS/ui/pulls", 2, 2),
		visit("https://github.com/Effect-TS/effect", 1, 6),
	]

	it("completes to the site visited most, counting all its pages", () => {
		expect(inlineCompletion(history, [], "dash")).toEqual({
			text: "dash.cloudflare.com",
			url: "https://dash.cloudflare.com/",
		})
		expect(inlineCompletion(history, [], "dash.")?.text).toBe("dash.cloudflare.com")
		expect(inlineCompletion(history, [], "dashl")?.text).toBe("dashlane.com")
	})

	it("keeps what was typed, `www.` and capitals included", () => {
		expect(inlineCompletion(history, [], "www.dashl")?.text).toBe("www.dashlane.com")
		expect(inlineCompletion(history, [], "DASH.c")?.text).toBe("DASH.cloudflare.com")
	})

	it("completes to a page once a path is typed, the one visited most", () => {
		expect(inlineCompletion(history, [], "github.com/E")).toEqual({
			text: "github.com/Effect-TS/ui/pulls",
			url: "https://github.com/Effect-TS/ui/pulls",
		})
	})

	it("counts open tabs as visits", () => {
		expect(inlineCompletion([], tabs, "news")?.text).toBe("news.ycombinator.com")
	})

	it("completes nothing that is already whole, has a space, or names a scheme", () => {
		expect(inlineCompletion(history, [], "dashlane.com")).toBeNull()
		expect(inlineCompletion(history, [], "dash board")).toBeNull()
		expect(inlineCompletion(history, [], "https://dash")).toBeNull()
		expect(inlineCompletion(history, [], "")).toBeNull()
		expect(inlineCompletion(history, [], "zzz")).toBeNull()
	})

	it("is offered first, above what was typed", () => {
		const completion = inlineCompletion(history, [], "dash.")
		const [first] = paletteSections(browser, history, "dash.", completion)
		expect(first?.items).toMatchObject([
			{ _tag: "Go", input: "dash.cloudflare.com", url: "https://dash.cloudflare.com/" },
			{ _tag: "Search", input: "dash." },
		])
	})

	it("does not promote Clear Cache above searching for 'clear'", () => {
		const [first] = paletteSections(browser, history, "clear", null)
		expect(first?.items[0]?._tag).toBe("Search")
	})
})

describe("Bark mod commands", () => {
	it("finds the store by name and from the previous extension manager name", () => {
		expect(labels("bark store", "Commands")).toContain("Bark Store & Extensions…")
		expect(labels("manage extensions", "Commands")).toContain("Bark Store & Extensions…")
	})
	it("offers the current 1Password action only while available", () => {
		const mod = { enabled: true, rows: [], status: "Ready" as const, manifest: ONE_PASSWORD_MOD }
		for (const providerState of ["Missing", "Installed", "Installing", "Unsupported"] as const) {
			const state = { ...browser, mods: [{ ...mod, providerState }] }
			const expected =
				providerState === "Missing"
					? ["Install 1Password"]
					: providerState === "Installed"
						? ["Open 1Password"]
						: []
			expect(labels("1password", "Bark mods", state)).toEqual(expected)
		}
	})
	it("finds commands by keyword but keeps hidden and split-mode commands out of results", () => {
		const mod = {
			manifest: {
				manifestVersion: 1 as const,
				id: "tracker",
				name: "Counter",
				commands: [{ title: "Pomodoro guide", url: "https://example.org/" }],
				ui: {
					source: "start()",
					commands: [{ id: "log", title: "Log a session", height: 160, keywords: ["pomodoro"] }],
				},
			},
			enabled: true,
			rows: [],
			status: "Ready" as const,
		}
		const state: BrowserState = { ...browser, mods: [mod] }
		expect(labels("pomodoro", "Bark mods", state).sort()).toEqual(["Log a session", "Pomodoro guide"])
		expect(
			labels("pomodoro", "Bark mods", { ...state, mods: [{ ...mod, hidden: ["commands"] }] }),
		).toEqual([])
		expect(labels("pomodoro", "Bark mods", { ...state, mods: [{ ...mod, enabled: false }] })).toEqual([])
		expect(
			labels("pomodoro", "Bark mods", { ...state, overlay: { _tag: "Palette", mode: "Split" } }),
		).toEqual([])
		expect(paletteSections(state, [], "Log a session")[0]?.items[0]?._tag).toBe("Search")
	})
	it("finds enabled links without taking over Enter or split mode", () => {
		const state: BrowserState = {
			...browser,
			mods: [true, false].map((enabled) => ({
				enabled,
				rows: [],
				status: "Ready",
				manifest: {
					manifestVersion: 1,
					id: enabled ? "one" : "two",
					name: "Reader",
					commands: [
						{ title: enabled ? "Morning news" : "Morning sports", url: "https://example.org/" },
					],
				},
			})),
		}
		expect(labels("Morning", "Bark mods", state)).toEqual(["Morning news"])
		expect(paletteSections(state, [], "Morning news")[0]?.items[0]?._tag).toBe("Search")
		expect(
			labels("Morning", "Bark mods", { ...state, overlay: { _tag: "Palette", mode: "Split" } }),
		).toEqual([])
	})
})

describe("the command bar's scopes, dedupe and ranking", () => {
	const scoped = (scope: PaletteScope, query: string, state: BrowserState = browser) =>
		paletteSections(state, [], query, null, {
			now: null,
			scope,
			keywords: [],
			memory: EMPTY_PALETTE_MEMORY,
		})

	it("lists only this profile's other tabs in the Tabs scope", () => {
		const sections = scoped(PaletteScope.cases.Tabs.make({}), "")
		expect(sections.map((each) => each.title)).toEqual(["Open Tabs"])
		expect(sections.flatMap((each) => each.items.map(label))).toEqual(["Hacker News", "Arc Browser"])
		expect(scoped(PaletteScope.cases.Tabs.make({}), "zzzz")).toEqual([])
	})

	it("lists every action but the ones that reopen the palette in the Actions scope", () => {
		const items = scoped(PaletteScope.cases.Actions.make({}), "").flatMap((each) => each.items.map(label))
		expect(items).toContain("Reload")
		expect(items).not.toContain("New Tab")
		expect(items).not.toContain("Open Location")
	})

	it("searches the site, the words escaped whole, in a site's scope", () => {
		const site = {
			name: "Spotify",
			keyword: "sp",
			template: "https://open.spotify.com/search/%s",
			color: null,
		}
		const [section] = scoped(PaletteScope.cases.Site.make({ site }), "AC/DC")
		expect(section?.items).toEqual([
			PaletteItem.SiteSearch({ site, input: "AC/DC", url: "https://open.spotify.com/search/AC%2FDC" }),
		])
		expect(scoped(PaletteScope.cases.Site.make({ site }), "")).toEqual([])
	})

	// A keyword with no %s opens its address on Return.
	it("puts a shortcut's address first, which Enter opens", () => {
		const repo = {
			name: "Notes repo",
			keyword: "ghnotes",
			template: "https://github.com/example/notes",
			color: null,
		}
		const [first] = paletteSections(browser, [], "ghnotes", null, {
			now: null,
			scope: null,
			keywords: [repo],
			memory: EMPTY_PALETTE_MEMORY,
		})
		expect(first?.items[0]).toEqual(
			PaletteItem.Shortcut({ site: repo, url: "https://github.com/example/notes" }),
		)
		const [words] = paletteSections(browser, [], "ghnotes issues", null, {
			now: null,
			scope: null,
			keywords: [repo],
			memory: EMPTY_PALETTE_MEMORY,
		})
		expect(words?.items[0]?._tag).toBe("Search")
	})

	it("keeps an open tab's row over the history's www, trailing-slash and same-title copies", () => {
		const github = tab("4", "Pull requests", "https://github.com/pulls")
		const state = { ...browser, tabs: [...tabs, github] }
		const history: Array<HistoryEntry> = [
			{ url: "https://www.github.com/pulls/", title: "Pull requests", favicon: null, lastVisit: 9 },
			{ url: "https://github.com/pulls?page=2", title: "Pull requests", favicon: null, lastVisit: 8 },
			{ url: "https://github.com/issues", title: "Issues", favicon: null, lastVisit: 7 },
		]
		const sections = paletteSections(state, history, "pull")
		const titled = (title: string) => sections.find((each) => each.title === title)?.items.map(label)
		expect(titled("Open Tabs")).toEqual(["Pull requests"])
		expect(titled("History")).toBeUndefined()
	})

	// Fable's review of #91: tabs the palette folded together could not be reached from it.
	it("lists two open documents of one title, and two tabs on one page, each", () => {
		const docs = [
			tab("4", "Untitled document", "https://docs.google.com/document/d/AAA"),
			tab("5", "Untitled document", "https://docs.google.com/document/d/BBB"),
			tab("6", "Pull requests", "https://github.com/pulls"),
			tab("7", "Pull requests", "https://github.com/pulls"),
		]
		const ids = (query: string) =>
			paletteSections({ ...browser, tabs: [...tabs, ...docs] }, [], query)
				.find((each) => each.title === "Open Tabs")
				?.items.map((item) => (item._tag === "SwitchTab" ? item.tab.id : ""))
		expect(ids("untitled")).toEqual(["4", "5"])
		expect(ids("pull requests")).toEqual(["6", "7"])
	})

	// Fable's re-check of #91: the history comes newest first, so the active tab's own page often leads it.
	it.each([
		["the other page", 2, 1],
		["the active tab's page", 1, 2],
	])(
		"keeps a visited page of the active tab's title that is another page, %s visited last",
		(_, other, own) => {
			const active = tab("1", "Untitled document", "https://docs.google.com/document/d/AAA")
			const state = { ...browser, tabs: [active, ...tabs.slice(1)] }
			const history: Array<HistoryEntry> = [
				{
					url: "https://docs.google.com/document/d/BBB",
					title: "Untitled document",
					favicon: null,
					lastVisit: other,
				},
				{
					url: "https://docs.google.com/document/d/AAA",
					title: "Untitled document",
					favicon: null,
					lastVisit: own,
				},
			].toSorted((a, b) => b.lastVisit - a.lastVisit)
			const visited = paletteSections(state, history, "untitled").find(
				(each) => each.title === "History",
			)
			expect(visited?.items.map((item) => (item._tag === "OpenHistory" ? item.entry.url : ""))).toEqual(
				["https://docs.google.com/document/d/BBB"],
			)
		},
	)

	it("keeps two untitled tabs on a site whose pages share titles apart", () => {
		const a = tab("4", "", "https://github.com/org/repo-a")
		const b = tab("5", "", "https://github.com/org/repo-b")
		const sections = paletteSections({ ...browser, tabs: [...tabs, a, b] }, [], "repo")
		const open = sections.find((each) => each.title === "Open Tabs")?.items
		expect(open?.map((item) => (item._tag === "SwitchTab" ? item.tab.id : ""))).toEqual(["4", "5"])
	})

	it("lists another open tab on the active tab's page", () => {
		const copy = tab("4", "Effect UI", "https://github.com/Effect-TS/ui")
		const sections = paletteSections({ ...browser, tabs: [...tabs, copy] }, [], "effect ui")
		const open = sections.find((each) => each.title === "Open Tabs")?.items
		expect(open?.map((item) => (item._tag === "SwitchTab" ? item.tab.id : ""))).toEqual(["4"])
	})

	it("gives a tab restored at launch and not seen since no recency lift", () => {
		const unseen = { ...tab("4", "Guide", "https://a.example/guide"), lastShown: 0 }
		const never = tab("5", "Guide", "https://b.example/guide")
		const state = { ...browser, tabs: [...tabs, never, unseen] }
		const sections = paletteSections(state, [], "guide", null, {
			now: 1_000,
			scope: null,
			keywords: [],
			memory: EMPTY_PALETTE_MEMORY,
		})
		const open = sections.find((each) => each.title === "Open Tabs")?.items
		expect(open?.map((item) => (item._tag === "SwitchTab" ? item.tab.id : ""))).toEqual(["5", "4"])
	})

	it("lets a page visited lately outrank an equal match visited long ago", () => {
		const now = 30 * 86_400_000
		const history: Array<HistoryEntry> = [
			{ url: "https://old.example/guide", title: "Guide", favicon: null, lastVisit: 0 },
			{ url: "https://new.example/guide", title: "Guide", favicon: null, lastVisit: now - 60_000 },
		]
		const sections = paletteSections(browser, history, "guide", null, {
			now,
			scope: null,
			keywords: [],
			memory: EMPTY_PALETTE_MEMORY,
		})
		const visited = sections.find((each) => each.title === "History")?.items
		expect(visited?.map((item) => (item._tag === "OpenHistory" ? item.entry.url : ""))).toEqual([
			"https://new.example/guide",
			"https://old.example/guide",
		])
	})

	describe("what it learned", () => {
		const now = 30 * 86_400_000
		const history: Array<HistoryEntry> = [
			{ url: "https://old.example/guide", title: "Guide", favicon: null, lastVisit: 0 },
			{ url: "https://new.example/guide", title: "Guide", favicon: null, lastVisit: now - 60_000 },
		]
		const learned = (memory: Partial<typeof EMPTY_PALETTE_MEMORY>) => ({
			now,
			scope: null,
			keywords: [],
			memory: { ...EMPTY_PALETTE_MEMORY, ...memory },
		})
		const urls = (items: ReadonlyArray<PaletteItem> | undefined) =>
			items?.map((item) => (item._tag === "OpenHistory" ? item.entry.url : ""))

		it("puts the page picked for the text before, its section first, so Enter opens it", () => {
			const sections = paletteSections(
				browser,
				history,
				" Guide",
				null,
				learned({ picks: [{ text: "guide", url: "https://old.example/guide" }] }),
			)
			expect(sections[0]?.title).toBe("History")
			expect(urls(sections[0]?.items)).toEqual([
				"https://old.example/guide",
				"https://new.example/guide",
			])
			expect(sections[1]?.title).toBe("Search")
		})

		it("offers the page picked for the text even when the text does not match it", () => {
			const sections = paletteSections(
				browser,
				history,
				"gd",
				null,
				learned({ picks: [{ text: "gd", url: "https://old.example/guide" }] }),
			)
			expect(urls(sections[0]?.items)?.[0]).toBe("https://old.example/guide")
		})

		it("leaves Enter to the inline completion the text plainly asks for", () => {
			const completion = { text: "guide", url: "https://guide.example/" }
			const sections = paletteSections(
				browser,
				history,
				"guide",
				completion,
				learned({ picks: [{ text: "guide", url: "https://old.example/guide" }] }),
			)
			expect(sections[0]?.title).toBe("Go to")
			expect(urls(sections.find((each) => each.title === "History")?.items)?.[0]).toBe(
				"https://old.example/guide",
			)
		})

		it("leaves Enter to an address typed out, even one a page was picked for", () => {
			const sections = paletteSections(
				browser,
				history,
				"old.example",
				null,
				learned({ picks: [{ text: "old.example", url: "https://old.example/guide" }] }),
			)
			expect(sections[0]?.title).toBe("Go to")
		})

		it("lifts a tab switched to often in the last week over an equal one", () => {
			const a = tab("4", "Guide", "https://a.example/guide")
			const b = tab("5", "Guide", "https://b.example/guide")
			const state = { ...browser, tabs: [...tabs, a, b] }
			const order = (switches: Record<string, Array<number>>) =>
				paletteSections(state, [], "guide", null, learned({ switches }))
					.find((each) => each.title === "Open Tabs")
					?.items.map((item) => (item._tag === "SwitchTab" ? item.tab.id : ""))
			expect(order({})).toEqual(["4", "5"])
			expect(order({ "5": [now - 1_000, now - 2_000] })).toEqual(["5", "4"])
			// Switches more than a week ago count for nothing.
			expect(order({ "5": [0, 1_000] })).toEqual(["4", "5"])
		})

		it("lifts a command run often from the palette, in the Commands and in the Actions scope", () => {
			const commands = (
				query: string,
				actions: Record<string, number>,
				scope: PaletteScope | null = null,
			) =>
				paletteSections(browser, [], query, null, { ...learned({ actions }), scope })
					.flatMap((section) => section.items)
					.flatMap((item) => (item._tag === "RunAction" ? [item.action.id] : []))
			expect(commands("zoom", {})[0]).toBe("ZoomIn")
			expect(commands("zoom", { ZoomOut: 3 })[0]).toBe("ZoomOut")
			const scoped = commands("", { Print: 2, ZoomOut: 5 }, PaletteScope.cases.Actions.make({}))
			expect(scoped[0]).toBe("ZoomOut")
			expect(scoped[1]).toBe("Print")
		})
	})

	describe("the search engine's suggestions", () => {
		const context = (suggestions: ReadonlyArray<string>) => ({
			now: null,
			scope: null,
			keywords: [],
			memory: EMPTY_PALETTE_MEMORY,
			suggestions,
		})
		const last = (state: BrowserState, query: string, suggestions: ReadonlyArray<string> = []) =>
			paletteSections(state, [], query, null, context(suggestions)).at(-1)

		it("asks before it shows any, last, as what is typed would go to the engine", () => {
			const notice = last(browser, "green tea")
			expect(notice?.title).toBe("Search suggestions")
			expect(notice?.items.map(label)).toEqual(["Suggestions On", "Suggestions Off"])
		})

		it("lists the engine's suggestions last once on, as searches, without the text typed", () => {
			const on: BrowserState = { ...browser, searchSuggestions: "On" }
			const suggested = last(on, "green tea", ["Green tea", "green tea benefits", "green tea latte"])
			expect(suggested?.items.map((item) => item._tag)).toEqual(["Search", "Search"])
			expect(suggested?.items.map(label)).toEqual(["green tea benefits", "green tea latte"])
		})

		it.each([
			["off", { searchSuggestions: "Off" }, "green tea"],
			["for an address", {}, "example.com"],
			["nor asks for a scheme it would not send", {}, "javascript:alert(1)"],
			["for an engine with none", { searchEngine: { _tag: "Kagi" } }, "green tea"],
			[
				"for an engine with none, once on with another",
				{ searchSuggestions: "On", searchEngine: { _tag: "Kagi" } },
				"green tea",
			],
			["opening beside the page", { overlay: { _tag: "Palette", mode: "Split" } }, "green tea"],
		] as const)("shows none %s", (_, overrides, query) => {
			const state: BrowserState = { ...browser, ...overrides }
			expect(last(state, query, ["green tea latte"])?.title).not.toBe("Search suggestions")
		})
	})

	// Arc's command bar lists each extension as "Extension: <name>".
	it("lists installed extensions among the commands", () => {
		const state = {
			...browser,
			extensions: [{ id: "dark", name: "Dark Reader", version: "1", pinned: false }],
		}
		expect(labels("dark", "Commands", state)).toContain("Extension: Dark Reader")
		expect(labels("dark", "Commands", { ...state, overlay: { _tag: "Palette", mode: "Split" } })).toEqual(
			[],
		)
	})

	it("includes unopened shared Favorites in Open Tabs, without duplicating opened ones or leaking into Split or Private", () => {
		const remote: Tab = {
			...tab("remote", "Linear", "https://linear.app/"),
			zone: "Favorite",
			favoriteKey: "fav-linear",
		}
		const workProfile = {
			...browser.profiles[0]!,
			id: ProfileId.make("work"),
			name: "Work",
			tabs: [remote],
		}
		const sharedState: BrowserState = {
			...browser,
			shareFavorites: true,
			sharedFavoriteOrder: [remote.id],
			profiles: [...browser.profiles, workProfile],
		}
		expect(labels("linear", "Open Tabs", sharedState)).toEqual(["Linear"])
		expect(labels("", "Open Tabs", sharedState)).toContain("Linear")
		// Once opened locally in this profile, the local tab stands in for it with no duplicate row.
		const opened: Tab = {
			...tab("local-linear", "Linear", "https://linear.app/"),
			zone: "Favorite",
			sharedFrom: "fav-linear",
		}
		expect(
			labels("linear", "Open Tabs", { ...sharedState, tabs: [...sharedState.tabs, opened] }),
		).toEqual(["Linear"])
		// Split mode and Private profiles do not offer shared Favorites.
		expect(
			labels("linear", "Open Tabs", {
				...sharedState,
				overlay: { _tag: "Palette", mode: "Split" },
			}),
		).toEqual([])
		const privateState: BrowserState = {
			...sharedState,
			profiles: [{ ...browser.profiles[0]!, private: true }, workProfile],
		}
		expect(labels("linear", "Open Tabs", privateState)).toEqual([])
	})
})

describe("keptPages", () => {
	const page = (n: number, changes: Partial<HistoryEntry> = {}): HistoryEntry => ({
		url: `https://site.example/${n}`,
		title: `Page ${n}`,
		favicon: null,
		lastVisit: n,
		visits: 1,
		...changes,
	})

	it("gives the history sent, its unchanged pages the objects they were", () => {
		const last = [page(1), page(2), page(3), page(4)]
		const next = [page(5), page(3, { lastVisit: 9, visits: 2 }), page(1), page(2, { title: "Renamed" })]
		const kept = keptPages(last, next)
		expect(kept).toEqual(next)
		expect(kept.map((entry) => last.includes(entry))).toEqual([false, false, true, false])
		expect(keptPages([], next)).toBe(next)
		expect(keptPages(last, [])).toEqual([])
	})

	it("tells a page counted from one saved before visits were", () => {
		const { visits: _, ...uncounted } = page(1)
		expect(keptPages([uncounted], [page(1)])[0]).toEqual(page(1))
	})
})

describe("a full history", () => {
	// A full history's first key once took over half a second, its texts all worked out on it; the palette
	// now works them out as the history arrives (`warmHistory`), so no key works out a page's text.
	it("works out none of 5,000 pages' texts on a key once the history is warmed", () => {
		const history: Array<HistoryEntry> = Array.from({ length: MAX_HISTORY }, (_, n) => ({
			url: `https://site-${n}.example/articles/${n}/a-page-about-${n % 97}`,
			title: `Article ${n}: notes on topic ${n % 97}`,
			favicon: null,
			lastVisit: n,
		}))
		const context = { now: MAX_HISTORY, scope: null, keywords: [], memory: EMPTY_PALETTE_MEMORY }
		// The tabs and the actions, which the history doesn't bring, are worked out on the first key.
		paletteSections(browser, [], "a", null, context)
		warmHistory(history)
		const before = fuzzyTextsWorked()
		for (const query of ["a", "ar", "art", "arti"])
			paletteSections(browser, history, query, null, context)
		expect(fuzzyTextsWorked()).toBe(before)
	})
})
