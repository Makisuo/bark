/**
 * What the command palette lists for a query, as sections in the order it shows them: where the typed
 * text goes, the open tabs it matches, and the browser's actions it matches. With nothing typed, or only
 * the active tab's own address, it suggests the other open tabs and a few actions. Pure, so it is tested without a browser.
 */
import {
	type Action,
	ACTIONS,
	actionAvailable,
	type ActionId,
	actionTitle,
	type BrowserState,
	resolveInput,
	searchUrl,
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
	RunAction: { readonly action: Action; readonly title: string }
}>
export const PaletteItem = Data.taggedEnum<PaletteItem>()

export interface PaletteSection {
	readonly title: string
	readonly items: ReadonlyArray<PaletteItem>
}

const MAX_TABS = 6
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

const section = (title: string, items: ReadonlyArray<PaletteItem>): Array<PaletteSection> =>
	items.length === 0 ? [] : [{ title, items }]

export const paletteSections = (browser: BrowserState, query: string): Array<PaletteSection> => {
	const text = query.trim()
	const others = browser.tabs.filter((tab) => tab.id !== browser.activeTabId)
	const actions = ACTIONS.filter((action) => actionAvailable(action.id, browser)).map((action) =>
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
		best(fuzzyScore(text, titleOf(tab)), fuzzyScore(text, tab.url.replace(/^https?:\/\/(www\.)?/, ""))),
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
		...section("Commands", matched.slice(0, MAX_ACTIONS)),
	]
}
