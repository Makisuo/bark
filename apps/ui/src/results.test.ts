import {
	type BrowserState,
	DEFAULT_PROFILE_ID,
	DEFAULT_THEME_ID,
	PRESET_THEMES,
	type Tab,
	TabId,
} from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { type PaletteItem, paletteSections } from "./results.ts"

const tab = (id: string, title: string, url: string): Tab => ({
	id: TabId.make(id),
	url,
	title,
	zone: "Today",
	favicon: null,
	loading: false,
	canGoBack: false,
	canGoForward: false,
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
		},
	],
	activeProfileId: DEFAULT_PROFILE_ID,
	tabs,
	activeTabId: TabId.make("1"),
	extensions: [],
	sidebarVisible: true,
	sidebarWidth: 260,
	overlay: { _tag: "Palette", mode: "NewTab" },
	site: null,
	arcImport: null,
	partition: "persist:test",
	themes: PRESET_THEMES,
	themeId: DEFAULT_THEME_ID,
	appearance: "Light",
	downloads: [],
	groups: [],
	liveFolders: [],
	agent: { enabled: true, clients: 0, driving: [] },
}

const label = (item: PaletteItem) =>
	item._tag === "SwitchTab" ? item.tab.title : item._tag === "RunAction" ? item.title : item.input

const labels = (query: string, title: string) =>
	paletteSections(browser, query)
		.filter((section) => section.title === title)
		.flatMap((section) => section.items.map(label))

describe("paletteSections", () => {
	it("suggests the other open tabs and some actions before anything is typed", () => {
		const sections = paletteSections(browser, "")
		expect(sections.map((section) => section.title)).toEqual(["Open Tabs", "Suggestions"])
		expect(labels("", "Open Tabs")).toEqual(["Hacker News", "Arc Browser"])
		expect(labels("", "Suggestions")).toContain("Copy URL")
	})

	it("keeps the suggestions under the active tab's own address", () => {
		const titles = paletteSections(browser, "https://github.com/Effect-TS/ui").map((each) => each.title)
		expect(titles).toEqual(["Go to", "Open Tabs", "Suggestions"])
	})

	it("puts where the typed text goes first: an address as it resolves", () => {
		const first = paletteSections(browser, " example.com ")[0]?.items[0]
		expect(first).toMatchObject({ _tag: "Go", input: "example.com", url: "https://example.com" })
	})

	it("searches for text that is not an address", () => {
		const first = paletteSections(browser, "effect ui docs")[0]?.items[0]
		expect(first).toMatchObject({ _tag: "Search", input: "effect ui docs" })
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

	it("leaves out actions that cannot run now", () => {
		expect(labels("back", "Commands")).not.toContain("Back")
		const withHistory = { ...browser, tabs: tabs.map((each) => ({ ...each, canGoBack: true })) }
		const titles = paletteSections(withHistory, "back").flatMap((section) => section.items.map(label))
		expect(titles).toContain("Back")
	})
})
