import {
	LiveFolderId,
	type BrowserState,
	type LiveFolder,
	type LiveFolderItem,
	LittleArcId,
	type ModManifest,
	type ModView,
	DEFAULT_PROFILE_ID,
} from "@bark/protocol"
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { App } from "./App.ts"
import { LittleArc } from "./LittleArc.ts"
import { ModWindow } from "./ModWindow.ts"
import { sidebar } from "./rune/fixture.ts"
import { runPlay } from "./test-play.ts"
import { TestShell, testBrowser } from "./test-shell.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const profile = DEFAULT_PROFILE_ID

const view = (manifest: ModManifest, extra: Partial<ModView> = {}): ModView => ({
	manifest,
	enabled: true,
	rows: [],
	status: "Ready",
	...extra,
})

const widget = (id: string, name: string, ui: NonNullable<ModManifest["ui"]>): ModView =>
	view({ manifestVersion: 1, id, name, ui })

const item = (n: number, extra: Partial<LiveFolderItem> = {}): LiveFolderItem => ({
	url: `https://github.com/acme/app/pull/${n}`,
	title: `Pull ${n}`,
	repository: "acme/app",
	number: n,
	role: "Author",
	draft: false,
	failing: false,
	...extra,
})

const folder = (extra: Partial<LiveFolder> = {}): LiveFolder => ({
	id: LiveFolderId.make("prs"),
	profile,
	source: "GitHubPullRequests",
	name: "Pull Requests",
	collapsed: false,
	status: "Ready",
	error: null,
	items: [item(1), item(2, { role: "Reviewer" })],
	...extra,
})

it("shows a live folder through each status and sends its commands for the header, key, item and menu", () =>
	runPlay(
		Effect.gen(function* () {
			const shell = yield* TestShell
			const play = yield* HtmlPlay.make(App, {})
			const base: BrowserState = sidebar(1)
			const id = LiveFolderId.make("prs")
			yield* shell.state({ ...base, liveFolders: [folder({ status: "SignedOut", items: [] })] })
			yield* TestHost.settle
			yield* play.expect(Locator.text("Click the key to sign in to GitHub")).toExist()
			yield* play.click(button("Sign in to GitHub"))

			yield* shell.state({ ...base, liveFolders: [folder({ status: "Loading", items: [] })] })
			yield* TestHost.settle
			yield* play.expect(button("Sign in to GitHub")).toBeAbsent()
			yield* play.expect(HtmlLocator.role("status", { name: "Loading" })).toExist()

			yield* shell.state({
				...base,
				liveFolders: [folder({ status: "Failed", error: "Rate limited" })],
			})
			yield* TestHost.settle
			yield* play.expect(HtmlLocator.role("img", { name: "Could not reach GitHub" })).toExist()

			yield* shell.state({ ...base, liveFolders: [folder()] })
			yield* TestHost.settle
			yield* play.expect(HtmlLocator.role("img", { name: "Could not reach GitHub" })).toBeAbsent()
			yield* play.expect(button(/Pull 2/)).toHaveAttribute("title", "acme/app #2 · review requested")
			yield* play.click(button(/Pull 2/))
			yield* play.click(button("Pull Requests"))
			yield* play.fire(Locator.attr("class", "live-folder"), "contextmenu", { x: 10.4, y: 20.6 })

			yield* shell.state({ ...base, liveFolders: [folder({ items: [] })] })
			yield* TestHost.settle
			yield* play.expect(Locator.text("No open pull requests")).toExist()

			// The active tab on a pull request's Files page marks the item as the current page.
			yield* shell.state({
				...base,
				tabs: base.tabs.map((tab, i) => (i === 0 ? { ...tab, url: item(1).url + "/files" } : tab)),
				liveFolders: [folder()],
			})
			yield* TestHost.settle
			yield* play.expect(button(/Pull 1/)).toHaveAttribute("aria-current", "page")

			// Collapsing hides the items.
			yield* shell.state({ ...base, liveFolders: [folder({ collapsed: true })] })
			yield* TestHost.settle
			yield* play.expect(button(/Pull 1/)).toBeAbsent()
			yield* play.expect(button("Pull Requests")).toHaveAttribute("aria-expanded", "false")

			expect(shell.sent).toEqual([
				{ _tag: "ConnectLiveFolder", id },
				{ _tag: "OpenLiveFolderItem", id, url: item(2).url },
				{ _tag: "ToggleLiveFolderCollapsed", id },
				{ _tag: "ShowLiveFolderMenu", id, x: 10, y: 21 },
			])
		}),
	))

const feed = widget("feed", "News Feed", { source: "ui", sidebar: { height: 80 } })
const news = view(
	{
		manifestVersion: 1,
		id: "news",
		name: "News",
		sidebar: {
			rows: [{ text: "{hits.0.title}", url: "{hits.0.url}" }],
			source: { url: "https://news.example/feed.json", minutes: 15 },
		},
	},
	{
		rows: [
			{ text: "Plain headline", url: null },
			{ text: "Linked headline", url: "https://news.example/a" },
		],
	},
)

it("lists sidebar mods by position and sends refresh, link and provider commands from their live state", () =>
	runPlay(
		Effect.gen(function* () {
			const shell = yield* TestShell
			const play = yield* HtmlPlay.make(App, {})
			const base: BrowserState = sidebar(1)
			const below = view(
				{
					manifestVersion: 1,
					id: "below",
					name: "Below Pins",
					sidebar: { position: "belowPins", rows: [{ text: "Footer" }] },
				},
				{ rows: [{ text: "Footer note", url: null }] },
			)
			const onePassword = view(
				{ manifestVersion: 1, id: "onepassword", name: "1Password", provider: "1password" },
				{ providerState: "Missing" },
			)
			yield* shell.state({ ...base, mods: [news, feed, below, onePassword] })
			yield* TestHost.settle
			yield* play.expect(HtmlLocator.role("region", { name: "News" })).toExist()
			yield* play.expect(HtmlLocator.role("region", { name: "Below Pins" })).toExist()
			yield* play.expect(Locator.text("Footer note")).toExist()
			yield* play.expect(Locator.attr("data-mod", "feed")).toExist()
			yield* play.expect(Locator.attr("data-surface", "sidebar")).toExist()
			yield* play.expect(button("Install 1Password")).toExist()

			yield* play.click(button("Refresh News"))
			yield* play.click(button(/Linked headline/))
			yield* play.click(button("Install 1Password"))

			// A failed refresh keeps its rows but says they are stale; a load in progress swaps the key for a spinner.
			yield* shell.state({ ...base, mods: [{ ...news, status: "Failed" }] })
			yield* TestHost.settle
			yield* play.expect(Locator.text("Out of date")).toExist()
			yield* shell.state({ ...base, mods: [{ ...news, status: "Loading" }] })
			yield* TestHost.settle
			yield* play.expect(button("Refresh News")).toBeAbsent()
			yield* play.expect(HtmlLocator.role("status", { name: "Refreshing" })).toExist()
			yield* shell.state({ ...base, mods: [{ ...news, rows: [], status: "Failed" }] })
			yield* TestHost.settle
			yield* play.expect(Locator.text("Unavailable")).toExist()

			// Disabled, hidden and provider-only changes remove or disable the surface.
			yield* shell.state({
				...base,
				mods: [
					{ ...news, hidden: ["sidebar"] },
					{ ...below, enabled: false },
					{ ...onePassword, providerState: "Installing" },
				],
			})
			yield* TestHost.settle
			yield* play.expect(HtmlLocator.role("region", { name: "News" })).toBeAbsent()
			yield* play.expect(HtmlLocator.role("region", { name: "Below Pins" })).toBeAbsent()
			yield* play.expect(button("Installing 1Password…")).toHaveAttribute("disabled")

			expect(shell.sent).toEqual([
				{ _tag: "RefreshMod", profile, id: "news" },
				{ _tag: "OpenModLink", profile, id: "news", url: "https://news.example/a" },
				{ _tag: "UseModProvider", profile, id: "onepassword", action: "Install" },
			])
		}),
	))

const tool = widget("tool", "Tool", {
	source: "ui",
	toolbar: { width: 40 },
	littleArc: { width: 56 },
	commands: [{ id: "open", title: "Panel", height: 120 }],
})

it("opens a mod command from the toolbar strip and follows its visibility", () =>
	runPlay(
		Effect.gen(function* () {
			const shell = yield* TestShell
			const play = yield* HtmlPlay.make(App, {})
			const base: BrowserState = sidebar(1)
			yield* shell.state({ ...base, mods: [tool] })
			yield* TestHost.settle
			yield* play.expect(Locator.attr("aria-label", "Bark mods")).toExist()
			yield* play.expect(Locator.attr("data-surface", "toolbar")).toHaveAttribute("data-width", "40")
			yield* play.click(button("Open Panel"))
			expect(shell.sent).toEqual([
				{ _tag: "OpenModCommand", profile, id: "tool", command: "open", detach: false },
			])

			// Hiding its commands keeps the widget but removes the expand button.
			yield* shell.state({ ...base, mods: [{ ...tool, hidden: ["commands"] }] })
			yield* TestHost.settle
			yield* play.expect(Locator.attr("data-surface", "toolbar")).toExist()
			yield* play.expect(button("Open Panel")).toBeAbsent()
			yield* shell.state({ ...base, mods: [{ ...tool, hidden: ["toolbar"] }] })
			yield* TestHost.settle
			yield* play.expect(Locator.attr("aria-label", "Bark mods")).toBeAbsent()
			yield* shell.state({ ...base, mods: [{ ...tool, enabled: false }] })
			yield* TestHost.settle
			yield* play.expect(Locator.attr("aria-label", "Bark mods")).toBeAbsent()
			expect(shell.sent).toHaveLength(1)
		}),
	))

it("pops a mod command out of a Little Arc window as a detached window for the active profile", () =>
	runPlay(
		Effect.gen(function* () {
			const shell = yield* TestShell
			const id = LittleArcId.make("little")
			const play = yield* HtmlPlay.make(LittleArc, { id })
			yield* shell.state({
				...testBrowser,
				mods: [tool],
				littleArcs: [
					{
						id,
						profile,
						title: "Page",
						url: "https://example.org/",
						favicon: null,
						loading: false,
						canGoBack: false,
						canGoForward: false,
						toast: null,
						move: null,
						prompt: null,
					},
				],
			})
			yield* TestHost.settle
			yield* play.expect(Locator.attr("data-surface", "littleArc")).toHaveAttribute("data-width", "56")
			yield* play.click(button("Pop out Panel"))
			expect(shell.sent).toEqual([
				{ _tag: "OpenModCommand", profile, id: "tool", command: "open", detach: true },
			])
		}),
	))

it("renders a detached mod window from its command and follows the mod being disabled or removed", () =>
	runPlay(
		Effect.gen(function* () {
			const shell = yield* TestShell
			const play = yield* HtmlPlay.make(ModWindow, { id: "tool", command: "open" })
			yield* play.expect(Locator.attr("data-surface", "window")).toBeAbsent()
			yield* shell.state({ ...testBrowser, mods: [tool] })
			yield* TestHost.settle
			yield* play.expect(Locator.text("Tool · Panel")).toExist()
			const frame = Locator.attr("data-surface", "window")
			yield* play.expect(frame).toHaveAttribute("data-command", "open")
			yield* play.expect(frame).toHaveAttribute("data-height", "window")
			yield* play.expect(frame).toHaveAttribute("data-profile", profile)

			// A fresh instance replaces the frame so the old one cannot write to its successor.
			yield* shell.state({ ...testBrowser, mods: [{ ...tool, instance: "second" }] })
			yield* TestHost.settle
			yield* play.expect(frame).toExist()

			yield* shell.state({ ...testBrowser, mods: [{ ...tool, hidden: ["commands"] }] })
			yield* TestHost.settle
			yield* play.expect(frame).toBeAbsent()
			yield* shell.state({ ...testBrowser, mods: [tool] })
			yield* TestHost.settle
			yield* play.expect(frame).toExist()
			yield* shell.state({ ...testBrowser, mods: [] })
			yield* TestHost.settle
			yield* play.expect(frame).toBeAbsent()
			yield* play.expect(Locator.text("Tool · Panel")).toBeAbsent()
			expect(shell.sent).toEqual([])
		}),
	))
