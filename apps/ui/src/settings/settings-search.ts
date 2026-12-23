/**
 * What the search in Settings finds: each section, and the settings on its page by the name they have there,
 * with other words people look for them by. A setting a host or a Private profile does not show is not found.
 */
import {
	type BrowserState,
	drawsOwnButtons,
	type SettingsSection,
	suggestsSearches,
	supports,
} from "@bark/protocol"
import { activeProfileOf } from "./ts-parts.ts"

export interface FoundSetting {
	readonly section: SettingsSection
	/** Its name on the page, or the section's own. */
	readonly title: string
}

interface Entry {
	readonly title: string
	readonly words?: string
	readonly shown?: (browser: BrowserState) => boolean
}

const outsidePrivate = (browser: BrowserState) => activeProfileOf(browser)?.private !== true

/** The settings of each section, in its page's order. */
const SETTINGS = {
	General: [
		{ title: "Default browser" },
		{ title: "Search engine", words: "google duckduckgo kagi custom" },
		{
			title: "Show search suggestions",
			words: "autocomplete",
			shown: (browser) => suggestsSearches(browser.searchEngine),
		},
		{ title: "Site search keywords", words: "shortcuts" },
		{ title: "Address bar", words: "url top unified layout" },
		{ title: "Show sidebar", words: "hide layout" },
		{ title: "Share Favorites across profiles", words: "spaces" },
		{ title: "Sidebar width", words: "resize layout" },
		{
			title: "Show window buttons",
			words: "close minimize maximize",
			shown: (browser) => drawsOwnButtons(browser.windowButtons),
		},
		{ title: "Air Traffic Control", words: "links routes open in profile", shown: outsidePrivate },
		{ title: "Archive inactive tabs after", words: "auto close disappear today never" },
		{ title: "Archive Little Arcs after", words: "auto close", shown: outsidePrivate },
		{ title: "Memory Saver", words: "ram sleep suspend tabs performance" },
		{
			title: "Ask before quitting",
			words: "quit confirm warn",
			shown: (browser) => supports(browser, "QuitConfirmation"),
		},
		{ title: "Bookmarks and history", words: "import chrome firefox edge brave vivaldi dia chromium" },
		{ title: "Import from Arc", words: "spaces" },
	],
	Appearance: [
		{ title: "Mode", words: "dark light auto theme" },
		{ title: "Window opacity", words: "transparent translucent" },
		{
			title: "Darken sites in Dark appearance",
			words: "mode websites",
			shown: (browser) => supports(browser, "AutoDarkMode"),
		},
		{ title: "Edit theme", words: "colours colors gradient grain" },
		{ title: "App icon", words: "dock", shown: (browser) => supports(browser, "AppIcon") },
	],
	Profiles: [
		{ title: "Encrypted folder sync", words: "icloud devices", shown: (browser) => browser.sync != null },
	],
	Shortcuts: [{ title: "Reset all shortcuts", words: "keys keyboard" }],
	Extensions: [],
	Privacy: [
		{ title: "Block ads and trackers", words: "adblock blocker ublock easylist" },
		{ title: "Share anonymous usage", words: "telemetry analytics data" },
		{ title: "Privacy policy" },
		{ title: "Clear browsing data", words: "cookies cache history delete" },
		{
			title: "Website storage",
			words: "site data cookies",
			shown: (browser) => browser.websiteStorage != null,
		},
	],
	Agents: [
		{ title: "Allow agent control", words: "mcp ai claude automation" },
		{ title: "Command line", words: "bark cli terminal" },
	],
	About: [
		{
			title: "Software update",
			words: "version upgrade",
			shown: (browser) => supports(browser, "Updates"),
		},
		{ title: "Beta updates", shown: (browser) => supports(browser, "Updates") },
		{ title: "Bark online", words: "website github" },
		{ title: "Keyboard shortcuts" },
		{ title: "Welcome to Bark", words: "setup guide onboarding" },
		{ title: "Intro", words: "animation" },
	],
} satisfies Record<SettingsSection, ReadonlyArray<Entry>>

/** Other words for a whole section, whose page has them all over. */
const SECTION_WORDS = {
	Profiles: "spaces accounts",
	Shortcuts: "keyboard keys hotkeys",
	General: "",
	Appearance: "",
	Extensions: "chrome web store mods addons plugins",
	Privacy: "",
	Agents: "",
	About: "",
} satisfies Record<SettingsSection, string>

const wordsOf = (text: string) =>
	text
		.toLowerCase()
		.split(/\s+/)
		.filter((word) => word !== "")

/** Whether each of `typed` starts a word of `text`: "arc" finds Archive, not Search. */
const startsWords = (typed: ReadonlyArray<string>, text: string) => {
	const words = wordsOf(text)
	return typed.every((each) => words.some((word) => word.startsWith(each)))
}

/** The settings on `section`'s page that this Bark shows. */
export const settingsIn = (section: SettingsSection, browser: BrowserState): ReadonlyArray<Entry> =>
	SETTINGS[section].filter((entry: Entry) => entry.shown?.(browser) !== false)

/** What `query` finds in `sections`: those named by it first, then those found by their other words. */
export const settingsMatching = (
	query: string,
	sections: ReadonlyArray<SettingsSection>,
	browser: BrowserState,
): ReadonlyArray<FoundSetting> => {
	const typed = wordsOf(query)
	if (typed.length === 0) return []
	const entries = sections.flatMap((section) =>
		[{ title: section, words: SECTION_WORDS[section] }, ...settingsIn(section, browser)].map(
			({ title, words = "" }: Entry) => ({ section, title, words }),
		),
	)
	const named = entries.filter((entry) => startsWords(typed, entry.title))
	const others = entries.filter(
		(entry) => !named.includes(entry) && startsWords(typed, `${entry.title} ${entry.words}`),
	)
	return [...named, ...others].map(({ section, title }) => ({ section, title }))
}
