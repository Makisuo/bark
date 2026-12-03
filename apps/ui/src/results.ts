/**
 * What the command palette lists for a query, as sections in the order it shows them: where the typed
 * text goes, the open tabs it matches, the archived tabs it matches, the pages in the profile's history it
 * matches that are neither open nor archived, and the browser's actions it matches. With nothing typed, or only
 * the active tab's own address, it suggests the other open tabs and a few actions. Pure, so it is tested without a browser.
 */
import {
	type Action,
	ACTIONS,
	actionAvailable,
	type ActionId,
	actionTitle,
	type ArchivedTab,
	type BrowserState,
	type History,
	paletteModeOf,
	resolveInput,
	searchUrl,
	splitOf,
	type Tab,
} from "@bark/protocol"
import { Data } from "effect"
import { fuzzyScore } from "./fuzzy.ts"
import { titleOf } from "./tabs.ts"

export type PaletteItem = Data.TaggedEnum<{
	/** The typed text is an address: `url` is where it leads. */
	Go: { readonly input: string; readonly url: string }
	/** The typed text is not an address, so it is searched for. */
	Search: { readonly input: string }
	SwitchTab: { readonly tab: Tab }
	/** A tab in the profile's Archive, opened again as a Today tab. */
	RestoreTab: { readonly tab: ArchivedTab }
	/** A page the profile visited before. */
	OpenHistory: { readonly entry: History[number] }
	RunAction: { readonly action: Action; readonly title: string }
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

/** The items that match, best first; items that match equally keep their order. */
const rank = <A>(items: ReadonlyArray<A>, score: (item: A) => number | null): Array<A> =>
	items
		.flatMap((item) => {
			const scored = score(item)
			return scored === null ? [] : [{ item, scored }]
		})
		.toSorted((a, b) => b.scored - a.scored)
		.map(({ item }) => item)

const best = (...scores: ReadonlyArray<number | null>) => {
	const matched = scores.filter((score) => score !== null)
	return matched.length === 0 ? null : Math.max(...matched)
}

/** An address as the palette matches it: without its scheme and `www.`. */
const bareUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "")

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

export const paletteSections = (
	browser: BrowserState,
	history: History,
	query: string,
): Array<PaletteSection> => {
	const text = query.trim()
	// Opening beside the page (⌃⇧=), the tabs are those that can join it, and actions have no place.
	const splitting = paletteModeOf(browser) === "Split"
	const onScreen = splitOf(browser.splits, browser.activeTabId)?.tabs ?? [browser.activeTabId]
	const others = browser.tabs.filter((tab) =>
		splitting ? tab.zone !== "Favorite" && !onScreen.includes(tab.id) : tab.id !== browser.activeTabId,
	)
	const actions = splitting
		? []
		: ACTIONS.filter((action) => actionAvailable(action.id, browser)).map((action) =>
				PaletteItem.RunAction({ action, title: actionTitle(action, browser) }),
			)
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
	const url = resolveInput(text)
	const tabs = rank(others, (tab) =>
		best(fuzzyScore(text, titleOf(tab)), fuzzyScore(text, bareUrl(tab.url))),
	)
	// A tab that is open again need not be offered from the Archive too.
	const openUrls = new Set(browser.tabs.map((tab) => tab.url))
	// An archived tab comes back as a tab of its own, not beside the page.
	const archived = splitting
		? []
		: archiveMatches(
				browser.archive.tabs.filter((tab) => !openUrls.has(tab.url)),
				text,
			)
	// Nor from the history, which also has every page an open or archived tab is on.
	// Opening beside the page, the Archive is left out, so the history offers those pages instead.
	const shown = new Set([...openUrls, ...(splitting ? [] : browser.archive.tabs.map((tab) => tab.url))])
	const visited = rank(
		history.filter((entry) => !shown.has(entry.url)),
		(entry) => best(fuzzyScore(text, entry.title), fuzzyScore(text, bareUrl(entry.url))),
	)
	const matched = rank(actions, ({ action, title }) =>
		best(fuzzyScore(text, title), fuzzyScore(text, action.title)),
	)
	return [
		url === searchUrl(text)
			? { title: "Search", items: [PaletteItem.Search({ input: text })] }
			: { title: "Go to", items: [PaletteItem.Go({ input: text, url })] },
		...section(
			"Open Tabs",
			tabs.slice(0, MAX_TABS).map((tab) => PaletteItem.SwitchTab({ tab })),
		),
		...section(
			"Archive",
			archived.slice(0, MAX_ARCHIVED).map((tab) => PaletteItem.RestoreTab({ tab })),
		),
		...section(
			"History",
			visited.slice(0, MAX_HISTORY).map((entry) => PaletteItem.OpenHistory({ entry })),
		),
		...section("Commands", matched.slice(0, MAX_ACTIONS)),
	]
}
