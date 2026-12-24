/**
 * The command bar's Arc parity: scopes (`%` Tab, Tab, a site's keyword and Tab), the keys that move its
 * highlight, ⌥Return into Split View, one row per page, and installed extensions as rows.
 */
import { type BrowserState, EMPTY_PALETTE_MEMORY, type Tab, TabId } from "@bark/protocol"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { mountOverlay as mount, runPlay as run } from "./test-play.ts"
import { testBrowser } from "./test-shell.ts"

const field = HtmlLocator.role("combobox", { name: "Search or enter URL" })
const pill = (name: string) => Locator.attr("aria-label", `Searching ${name}`)
const highlighted = (name: string) =>
	Locator.inside(Locator.attr("aria-selected", "true"), Locator.text(name))

const tab = (id: string, title: string, url: string, lastShown?: number): Tab => {
	const made: Tab = {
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
	}
	return lastShown === undefined ? made : { ...made, lastShown }
}

const tabs = [
	tab("0", "Home", "https://home.example/", 50),
	tab("1", "Old notes", "https://notes.example/", 10),
	tab("2", "Never seen", "https://unseen.example/"),
	tab("3", "Recent mail", "https://mail.example/", 40),
]

const browser = (overrides: Partial<BrowserState> = {}): BrowserState => ({
	...testBrowser,
	tabs,
	activeTabId: TabId.make("0"),
	overlay: { _tag: "Palette", mode: "NewTab" },
	...overrides,
})

/** The titles in the order the page lists them. */
const order = (text: string, titles: ReadonlyArray<string>) =>
	titles.toSorted((a, b) => text.indexOf(a) - text.indexOf(b))

it("narrows to this profile's tabs with % and Tab, the one seen last first, and switches with Enter", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* play.type(field, "%")
			yield* play.expect(Locator.text("Search Tabs")).toExist()
			yield* play.keydown(field, "Tab")
			yield* play.expect(pill("Tabs")).toExist()
			yield* play.expect(field).toHaveValue("")
			const titles = ["Recent mail", "Old notes", "Never seen"]
			expect(order(play.root.text(), titles)).toEqual(titles)
			// Typed, the tabs that match, best first; the history and actions stay out.
			yield* play.type(field, "notes")
			yield* play.expect(highlighted("Old notes")).toExist()
			yield* play.expect(Locator.text("Recent mail")).toBeAbsent()
			yield* play.keydown(field, "Enter")
			// It learns the tab picked for the text, which then ranks first for it.
			expect(shell.sent).toEqual([
				{
					_tag: "RememberPalettePick",
					typed: "notes",
					pick: { _tag: "Page", url: "https://notes.example/" },
				},
				{ _tag: "SelectTab", id: "1" },
			])
		}),
	))

it("narrows to the actions with Tab on the empty field and runs one with Enter", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* play.keydown(field, "Tab")
			yield* play.expect(pill("Actions")).toExist()
			yield* play.expect(field).toHaveAttribute("placeholder", "Search…")
			yield* play.type(field, "reload")
			yield* play.expect(highlighted("Reload")).toExist()
			yield* play.keydown(field, "Enter")
			// It counts the run, so an action used often rises.
			expect(shell.sent).toEqual([
				{ _tag: "RememberPalettePick", typed: "reload", pick: { _tag: "Action", id: "Reload" } },
				{ _tag: "RunAction", id: "Reload" },
			])
		}),
	))

it("searches a site in its own colour after its keyword and Tab, and gives the keyword back on Backspace", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* play.type(field, "you")
			yield* play.expect(Locator.text("Search YouTube")).toExist()
			yield* play.keydown(field, "Tab")
			yield* play.expect(pill("YouTube")).toHaveAttribute("data-color", "#FF0000")
			// Backspace on the empty field leaves the scope with its keyword typed again.
			yield* play.keydown(field, "Backspace", { selectionStart: 0, selectionEnd: 0 })
			yield* play.expect(pill("YouTube")).toBeAbsent()
			yield* play.expect(field).toHaveValue("you")
			yield* play.keydown(field, "Tab")
			yield* play.type(field, "lofi beats")
			yield* play.expect(Locator.text("Search YouTube")).toExist()
			yield* play.keydown(field, "Enter")
			expect(shell.sent).toEqual([
				{
					_tag: "OpenTab",
					input: "https://www.youtube.com/results?search_query=lofi%20beats",
					search: true,
				},
			])
		}),
	))

it("leaves a scope on Escape without closing, and closes on the next Escape", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* play.type(field, "%")
			yield* play.keydown(field, "Tab")
			yield* play.keydown(field, "Escape")
			yield* play.expect(pill("Tabs")).toBeAbsent()
			expect(shell.sent).toEqual([])
			yield* play.keydown(field, "Escape")
			expect(shell.sent).toEqual([{ _tag: "CloseOverlay" }])
		}),
	))

it("moves the highlight with ⌃J and ⌃K and with ⌃N and ⌃P", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* play.type(field, "%")
			yield* play.keydown(field, "Tab")
			yield* play.expect(highlighted("Recent mail")).toExist()
			yield* play.keydown(field, "j", { ctrl: true })
			yield* play.expect(highlighted("Old notes")).toExist()
			yield* play.keydown(field, "n", { ctrl: true })
			yield* play.expect(highlighted("Never seen")).toExist()
			yield* play.keydown(field, "p", { ctrl: true })
			yield* play.expect(highlighted("Old notes")).toExist()
			yield* play.keydown(field, "k", { ctrl: true })
			yield* play.expect(highlighted("Recent mail")).toExist()
		}),
	))

it("opens the result beside the page in Split View with ⌥Return", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* play.type(field, "https://example.org/")
			yield* play.keydown(field, "Enter", { alt: true })
			yield* play.type(field, "%")
			yield* play.keydown(field, "Tab")
			yield* play.keydown(field, "Enter", { alt: true })
			expect(shell.sent).toEqual([
				{ _tag: "SplitWithNewTab", input: "https://example.org/" },
				{ _tag: "SplitWithTab", id: "3", side: "Right" },
			])
		}),
	))

it("keeps the open tab's row over the history's www and trailing-slash copies of its page", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const docs = tab("4", "Bark docs", "https://bark.example/docs", 5)
			yield* shell.state(browser({ tabs: [...tabs, docs] }))
			yield* play.type(field, "bark docs")
			yield* shell.history([
				{
					url: "https://www.bark.example/docs/",
					title: "Bark docs",
					favicon: null,
					lastVisit: 9,
					visits: 30,
				},
				{
					url: "https://bark.example/docs/",
					title: "Bark docs",
					favicon: null,
					lastVisit: 8,
					visits: 4,
				},
			])
			yield* play.expect(Locator.text("History")).toBeAbsent()
			yield* play.expect(Locator.text("Switch to Tab")).toExist()
			yield* play.keydown(field, "ArrowDown")
			yield* play.keydown(field, "Enter")
			expect(shell.sent).toEqual([
				{
					_tag: "RememberPalettePick",
					typed: "bark docs",
					pick: { _tag: "Page", url: "https://bark.example/docs" },
				},
				{ _tag: "SelectTab", id: "4" },
			])
		}),
	))

it("lists an installed extension as Extension: <name> and opens its popup with Enter", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const reader = { id: "reader", name: "Dark Reader", version: "1", pinned: false }
			yield* shell.state(browser({ extensions: [reader] }))
			yield* play.keydown(field, "Tab")
			yield* play.type(field, "dark")
			yield* play.expect(highlighted("Extension: Dark Reader")).toExist()
			yield* play.keydown(field, "Enter")
			expect(shell.sent).toEqual([
				{
					_tag: "ActivateExtension",
					id: "reader",
					profile: testBrowser.activeProfileId,
					menu: false,
					anchor: { x: 0, y: 0, width: 0, height: 0 },
					alignment: "bottom left",
				},
			])
		}),
	))

it("shows an extension's keys beside it, unless an action of Bark's has them", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const reader = { id: "reader", name: "Dark Reader", version: "1", pinned: false }
			yield* shell.state(browser({ extensions: [{ ...reader, shortcut: "⇧⌘X" }] }))
			yield* play.keydown(field, "Tab")
			yield* play.type(field, "dark")
			yield* play.expect(highlighted("Extension: Dark Reader")).toExist()
			yield* play.expect(highlighted("⇧⌘X")).toExist()
			yield* shell.state(browser({ extensions: [{ ...reader, shortcut: "⌘T" }] }))
			yield* play.expect(highlighted("Extension: Dark Reader")).toExist()
			yield* play.expect(highlighted("⌘T")).toBeAbsent()
		}),
	))

it("keeps the one field through entering a scope, Backspace out of it and Escape", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* play.expect(field).toExist()
			const opened = play.root.get(field)
			yield* play.type(field, "you")
			yield* play.keydown(field, "Tab")
			yield* play.expect(pill("YouTube")).toExist()
			expect(play.root.get(field)).toBe(opened)
			yield* play.keydown(field, "Backspace", { selectionStart: 0, selectionEnd: 0 })
			yield* play.expect(pill("YouTube")).toBeAbsent()
			expect(play.root.get(field)).toBe(opened)
			yield* play.keydown(field, "Tab")
			yield* play.keydown(field, "Escape")
			yield* play.expect(pill("YouTube")).toBeAbsent()
			expect(play.root.get(field)).toBe(opened)
		}),
	))

it("offers no actions scope in Split View, where the palette only adds pages", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser({ overlay: { _tag: "Palette", mode: "Split" } }))
			// Tab is left to the page: there are no actions to narrow to beside a split.
			yield* play.keydown(field, "Tab")
			yield* play.expectIgnored()
			yield* play.expect(pill("Actions")).toBeAbsent()
			yield* play.type(field, "%")
			yield* play.keydown(field, "Tab")
			yield* play.expect(pill("Tabs")).toExist()
		}),
	))

it("switches with ⌥Return where a Favorite can't hold a split", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const favorite: Tab = {
				...tab("5", "Calendar", "https://calendar.example/", 60),
				zone: "Favorite",
			}
			yield* shell.state(browser({ tabs: [...tabs, favorite], activeTabId: TabId.make("5") }))
			yield* play.type(field, "https://example.org/")
			yield* play.keydown(field, "Enter", { alt: true })
			yield* play.type(field, "%")
			yield* play.keydown(field, "Tab")
			yield* play.keydown(field, "Enter", { alt: true })
			expect(shell.sent).toEqual([
				{ _tag: "OpenTab", input: "https://example.org/" },
				{ _tag: "SelectTab", id: "0" },
			])
		}),
	))

// As in Arc, Tab narrows to the site before it takes a completion to another one.
it("narrows to a site on Tab even while the history completes the text to another", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* shell.history([
				{ url: "https://yogaworks.example/", title: "Yoga", favicon: null, lastVisit: 9, visits: 30 },
			])
			yield* play.type(field, "yo")
			yield* play.expect(Locator.text("Search YouTube")).toExist()
			yield* play.keydown(field, "Tab")
			yield* play.expect(pill("YouTube")).toExist()
			yield* play.expect(field).toHaveValue("")
		}),
	))

it("leaves Shift-Tab to the page: it neither narrows nor takes the completion", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* shell.history([
				{ url: "https://youtube.com/", title: "YouTube", favicon: null, lastVisit: 9, visits: 30 },
			])
			// "yo" both completes to youtube.com and offers YouTube's search: Tab would take either.
			yield* play.type(field, "yo")
			yield* play.expect(Locator.text("Search YouTube")).toExist()
			yield* play.keydown(field, "Tab", { shift: true })
			yield* play.expectIgnored()
			yield* play.expect(pill("YouTube")).toBeAbsent()
			yield* play.expect(field).toHaveValue("yo")
		}),
	))

// Arc's Delete Suggestion, ⌥⌘⌫ on a visited page's row.
it("deletes the highlighted visited page from the history with ⌥⌘⌫, and nothing else", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* shell.history([
				{ url: "https://recipes.example/soup", title: "Soup recipe", favicon: null, lastVisit: 9 },
				{ url: "https://recipes.example/bread", title: "Bread recipe", favicon: null, lastVisit: 8 },
			])
			yield* play.type(field, "recipe")
			// The completed address is first and is no visited page's row: ⌥⌘⌫ leaves it.
			yield* play.keydown(field, "Backspace", { alt: true, meta: true })
			yield* play.expect(Locator.text("Soup recipe")).toExist()
			// Below the completed address and the search of the text.
			yield* play.keydown(field, "ArrowDown")
			yield* play.keydown(field, "ArrowDown")
			yield* play.expect(highlighted("Soup recipe")).toExist()
			yield* play.keydown(field, "Backspace", { alt: true, meta: true })
			yield* play.expect(Locator.text("Soup recipe")).toBeAbsent()
			yield* play.expect(highlighted("Bread recipe")).toExist()
			yield* play.expect(field).toHaveValue("recipe")
			expect(shell.sent).toEqual([{ _tag: "DeleteHistoryEntry", url: "https://recipes.example/soup" }])
		}),
	))

it("puts the page picked for the text before first, so Enter opens it again, as Arc learns", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* shell.history([
				{ url: "https://soup.example/", title: "Soup recipe", favicon: null, lastVisit: 9 },
				{ url: "https://bread.example/", title: "Bread recipe", favicon: null, lastVisit: 8 },
			])
			yield* play.type(field, "recipe")
			// Nothing learned, Enter searches the text.
			yield* play.expect(highlighted("recipe")).toExist()
			yield* play.expect(highlighted("Bread recipe")).toBeAbsent()
			yield* shell.paletteMemory({
				...EMPTY_PALETTE_MEMORY,
				picks: [{ text: "recipe", url: "https://bread.example/" }],
			})
			yield* play.expect(highlighted("Bread recipe")).toExist()
			const titles = ["Bread recipe", "Soup recipe"]
			expect(order(play.root.text(), titles)).toEqual(titles)
			yield* play.keydown(field, "Enter")
			expect(shell.sent).toEqual([
				{
					_tag: "RememberPalettePick",
					typed: "recipe",
					pick: { _tag: "Page", url: "https://bread.example/" },
				},
				{ _tag: "OpenTab", input: "https://bread.example/" },
			])
		}),
	))

it("lists the actions run most from the palette first in the Actions scope", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* shell.paletteMemory({ ...EMPTY_PALETTE_MEMORY, actions: { Print: 2, ZoomOut: 5 } })
			yield* play.keydown(field, "Tab")
			yield* play.expect(pill("Actions")).toExist()
			const titles = ["Zoom Out", "Print…", "Close Tab"]
			expect(order(play.root.text(), titles)).toEqual(titles)
			yield* play.expect(highlighted("Zoom Out")).toExist()
		}),
	))

it("asks before it shows the engine's suggestions, then lists them for the text and searches one", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* play.type(field, "green tea")
			// Not asked yet: nothing typed goes to the engine.
			expect(shell.sent).toEqual([])
			yield* play.click(Locator.text("Show suggestions from Google"))
			expect(shell.sent).toEqual([{ _tag: "SetSearchSuggestions", mode: "On" }])
			yield* shell.state(browser({ searchSuggestions: "On" }))
			yield* play.expect(Locator.text("Show suggestions from Google")).toBeAbsent()
			expect(shell.sent.at(-1)).toEqual({ _tag: "SuggestSearches", text: "green tea" })
			// An answer for text typed before is not this text's.
			yield* shell.suggestions({ text: "green", suggestions: ["green day"] })
			yield* shell.suggestions({ text: "green tea", suggestions: ["green tea latte"] })
			yield* play.expect(Locator.text("green tea latte")).toExist()
			yield* play.expect(Locator.text("green day")).toBeAbsent()
			yield* play.click(Locator.text("green tea latte"))
			expect(shell.sent.at(-1)).toEqual({ _tag: "OpenTab", input: "green tea latte", search: true })
		}),
	))

it("keeps a row highlighted when answering the notice with Return takes its rows away", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* play.type(field, "green tea")
			// Up from the first row wraps to the last: the notice's "Don’t show search suggestions".
			yield* play.keydown(field, "ArrowUp")
			yield* play.expect(highlighted("Don’t show search suggestions")).toExist()
			yield* play.keydown(field, "Enter")
			expect(shell.sent.at(-1)).toEqual({ _tag: "SetSearchSuggestions", mode: "Off" })
			yield* shell.state(browser({ searchSuggestions: "Off" }))
			yield* play.expect(Locator.text("Don’t show search suggestions")).toBeAbsent()
			yield* play.keydown(field, "Enter")
			expect(shell.sent.at(-1)?._tag).not.toBe("SetSearchSuggestions")
		}),
	))

it("searches an engine's suggestion that reads as an address rather than visiting it", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser({ searchSuggestions: "On" }))
			yield* play.type(field, "amaz")
			yield* shell.suggestions({ text: "amaz", suggestions: ["amazon.com"] })
			yield* play.click(Locator.text("amazon.com"))
			expect(shell.sent.at(-1)).toEqual({
				_tag: "OpenTab",
				input: "https://www.google.com/search?q=amazon.com",
				search: true,
			})
		}),
	))

it("opens an address whose query or fragment follows its host, rather than searching for it", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* play.type(field, "localhost:5173#/orders?token=secret")
			yield* play.keydown(field, "Enter")
			expect(shell.sent.at(-1)).toEqual({
				_tag: "OpenTab",
				input: "localhost:5173#/orders?token=secret",
			})
		}),
	))

it.each(["node.js", "3.14"])("searches for %s, which only looks like an address", (text) =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* play.type(field, text)
			yield* play.keydown(field, "Enter")
			expect(shell.sent.at(-1)).toEqual({ _tag: "OpenTab", input: text, search: true })
		}),
	),
)

it("never sends an address, or what passes for one, for suggestions", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser({ searchSuggestions: "On" }))
			yield* play.type(field, "localhost:3000/admin?token=secret")
			yield* play.expect(highlighted("localhost:3000/admin?token=secret")).toExist()
			// It tells the shell only that nothing may be asked, which stops an ask still waiting.
			expect(shell.sent).toEqual([{ _tag: "SuggestSearches", text: "" }])
		}),
	))

it.each([
	["4111 1111 111", "4111 1111 1111 1111"],
	["intranet", "intranet/payroll"],
])("stops the ask for %s once the text turns private as %s", (first, then) =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser({ searchSuggestions: "On" }))
			yield* play.type(field, first)
			expect(shell.sent.at(-1)).toEqual({ _tag: "SuggestSearches", text: first })
			yield* play.type(field, then)
			expect(shell.sent.at(-1)).toEqual({ _tag: "SuggestSearches", text: "" })
		}),
	),
)

it("never asks for suggestions in the Private profile", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			const profiles = testBrowser.profiles.map((profile) => ({ ...profile, private: true }))
			yield* shell.state(browser({ profiles, searchSuggestions: "On" }))
			yield* play.type(field, "green tea")
			yield* play.expect(highlighted("green tea")).toExist()
			expect(shell.sent).toEqual([])
		}),
	))

it("leaves an empty field empty on Backspace once its scope is gone", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* play.type(field, "%")
			yield* play.keydown(field, "Tab")
			yield* play.expect(pill("Tabs")).toExist()
			yield* play.keydown(field, "Escape")
			yield* play.expect(pill("Tabs")).toBeAbsent()
			yield* play.expect(field).toHaveValue("")
			// No scope to leave: what was typed before the scope does not come back.
			yield* play.keydown(field, "Backspace")
			yield* play.expectIgnored()
			yield* play.expect(field).toHaveValue("")
		}),
	))

it("picks the highlighted row with Return under any modifier", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			yield* play.type(field, "%")
			yield* play.keydown(field, "Tab")
			yield* play.type(field, "notes")
			yield* play.expect(highlighted("Old notes")).toExist()
			yield* play.keydown(field, "Enter", { meta: true })
			expect(shell.sent).toContainEqual({ _tag: "SelectTab", id: "1" })
		}),
	))

it("gives a row that changes from a page to a search the search's glyph", () =>
	run(
		Effect.gen(function* () {
			const { play, shell } = yield* mount
			yield* shell.state(browser())
			// With nothing typed the first row is a tab, under its letter's tile.
			yield* play
				.expect(
					Locator.inside(
						Locator.attr("aria-selected", "true"),
						Locator.attr("class", "favicon placeholder"),
					),
				)
				.toExist()
			yield* play.type(field, "zzzzqq")
			yield* play.expect(highlighted("zzzzqq")).toExist()
			yield* play
				.expect(
					Locator.inside(
						Locator.attr("aria-selected", "true"),
						Locator.attr("class", "favicon placeholder"),
					),
				)
				.toBeAbsent()
		}),
	))
