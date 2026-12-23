import { Effect } from "effect"
import { expect, it } from "vitest"
import { withBrowser } from "./test-browser.ts"

it.each(["darwin", "win32", "linux"] as const)("undoes Clear Today in place on %s", (platform) =>
	withBrowser(
		(browser, memory) =>
			Effect.sync(() => {
				const main = memory.commands.find((cmd) => cmd.op === "window" && cmd.role === "main")!
				const urls = () => browser.state().tabs.map((tab) => tab.url)
				browser.openTab("https://a.example/", true, "Today")
				browser.openTab("https://b.example/", true, "Today")
				const active = browser.openTab("https://c.example/", true, "Today")
				const before = urls()
				const closed = browser.state().closedTabs
				memory.emit({ _tag: "Shortcut", id: main.id, key: "⇧⌘K" })
				expect(urls()).toEqual(["https://c.example/"])
				memory.emit({ _tag: "Shortcut", id: main.id, key: "⌘Z" })
				expect(urls()).toEqual(before)
				expect(browser.activeTabId()).toBe(active)
				expect(browser.state().closedTabs).toBe(closed)
				expect(memory.commands.findLast((cmd) => cmd.op === "shortcuts")?.pageFirst).toContain("⌘Z")
			}),
		{ desktop: { platform } },
	),
)

it("undoes moves and closes in order, showing a tab ⌘Z reopens, leaving ⇧⌘T to reopen and select", () =>
	withBrowser(
		(browser, memory) =>
			Effect.gen(function* () {
				const main = memory.commands.find((cmd) => cmd.op === "window" && cmd.role === "main")!
				const press = (key: string) => memory.emit({ _tag: "Shortcut", id: main.id, key })
				const a = browser.openTab("https://a.example/", true, "Today")
				const b = browser.openTab("https://b.example/", true, "Today")
				const rows = () => browser.state().tabs.map(({ url, zone }) => [url, zone])
				const before = rows()
				browser.move(a, "Pinned", 0)
				const moved = rows()
				expect(moved).not.toEqual(before)
				press("⌘W")
				while (!browser.state().closedTabs) yield* Effect.yieldNow
				expect(browser.activeTabId()).not.toBe(b)
				const active = browser.activeTabId()
				press("⌘Z")
				expect(rows()).toEqual(moved)
				const shown = browser.activeTabId()
				expect(browser.state().tabs.find((tab) => tab.id === shown)?.url).toBe("https://b.example/")
				browser.run({ _tag: "SelectTab", id: active! })
				press("⌘Z")
				expect(rows()).toEqual(before)
				const added = browser.openTab("https://d.example/", true, "Today")
				const withAdded = rows()
				press("⌘W")
				while (!browser.state().closedTabs) yield* Effect.yieldNow
				press("⇧⌘T")
				const reopened = browser.activeTabId()
				expect(reopened).not.toBe(added)
				expect(browser.state().tabs.find((tab) => tab.id === reopened)?.url).toBe(
					"https://d.example/",
				)
				press("⌘Z")
				expect(rows()).toEqual(withAdded)
				expect(browser.activeTabId()).toBe(reopened)
			}),
		{ desktop: { platform: "darwin" } },
	))

it("restores a selection dragged to the top without moving newly opened tabs", () =>
	withBrowser(
		(browser, memory) =>
			Effect.sync(() => {
				const main = memory.commands.find((cmd) => cmd.op === "window" && cmd.role === "main")!
				const a = browser.openTab("https://a.example/", true, "Today")
				browser.openTab("https://b.example/", true, "Today")
				const c = browser.openTab("https://c.example/", true, "Today")
				browser.openTab("https://d.example/", true, "Today")
				const ids = () => browser.state().tabs.map((tab) => tab.id)
				const before = ids()
				browser.move(c, "Today", 0, [c, a])
				expect(ids().slice(0, 2)).toEqual([c, a])
				const newTab = browser.openTab("https://new.example/", true, "Today")
				memory.emit({ _tag: "Shortcut", id: main.id, key: "⌘Z" })
				expect(ids()).toEqual([newTab, ...before])
			}),
		{ desktop: { platform: "darwin" } },
	))

it("keeps Undo in its profile and restores a pin's name and folder after unpinning", () =>
	withBrowser(
		(browser, memory) =>
			Effect.gen(function* () {
				const main = memory.commands.find((cmd) => cmd.op === "window" && cmd.role === "main")!
				const press = (key: string) => memory.emit({ _tag: "Shortcut", id: main.id, key })
				const first = browser.state().activeProfileId
				const id = browser.openTab("https://news.example/", true, "Today")
				const tab = () => browser.state().tabs.find((row) => row.id === id)
				browser.runUserAction("NewFolder", "Ui")
				const folder = browser.state().folders[0]!.id
				browser.run({ _tag: "RenameFolder", id: folder, name: "Reading" })
				browser.run({ _tag: "MovePinnedTab", id, folder, index: 0 })
				browser.run({ _tag: "RenameTab", id, name: "News" })
				browser.move(id, "Today", 0)
				expect(tab()?.zone).toBe("Today")
				browser.runUserAction("NewProfile", "Ui")
				while (browser.state().activeProfileId === first) yield* Effect.yieldNow
				const other = browser.state().tabs
				press("⌘Z")
				expect(browser.state().tabs).toEqual(other)
				press("⌃1")
				expect(tab()?.zone).toBe("Today")
				press("⌘Z")
				expect(tab()).toMatchObject({ zone: "Pinned", name: "News", folder })
				press("⌘Z")
				expect(tab()?.zone).toBe("Today")
			}),
		{ desktop: { platform: "darwin" } },
	))

it("returns a split to its original row when either pane is dragged", () =>
	withBrowser(
		(browser) =>
			Effect.sync(() => {
				const left = browser.openTab("https://left.example/", true, "Today")
				const right = browser.openTab("https://right.example/", false, "Today")
				browser.run({ _tag: "SplitWithTab", id: right, side: "Right" })
				browser.openTab("https://above.example/", true, "Today")
				const order = () => browser.state().tabs.map(({ id, zone }) => [id, zone])
				const before = order()
				for (const pane of [left, right]) {
					browser.move(pane, "Today", 0)
					expect(order()).not.toEqual(before)
					browser.runUserAction("UndoSidebar", "Ui")
					expect(order()).toEqual(before)
				}
			}),
		{ desktop: { platform: "darwin" } },
	))

it("leaves previous sessions' closed tabs to ⇧⌘T", () =>
	withBrowser(
		(browser) =>
			Effect.gen(function* () {
				browser.openTab("https://closed.example/", true, "Today")
				browser.runUserAction("CloseTab", "Ui")
				while (!browser.state().closedTabs) yield* Effect.yieldNow
				expect(browser.state().canUndoSidebar).toBe(true)
			}),
		{
			desktop: { platform: "darwin" },
			afterRestart: (browser) =>
				Effect.sync(() => {
					expect(browser.state().canUndoSidebar).toBe(false)
					browser.runUserAction("UndoSidebar", "Ui")
					expect(browser.state().closedTabs).toBe(1)
					browser.runUserAction("ReopenClosedTab", "Ui")
					expect(browser.state().closedTabs).toBe(0)
					expect(browser.state().tabs.find((tab) => tab.id === browser.activeTabId())?.url).toBe(
						"https://closed.example/",
					)
				}),
		},
	))

it("focuses the restored page once when undoing the last tab's close", () =>
	withBrowser(
		(browser, memory) =>
			Effect.gen(function* () {
				const initial = browser.state().tabs
				browser.openTab("https://last.example/", true, "Today")
				for (const tab of initial) browser.close(tab.id)
				browser.runUserAction("CloseTab", "Ui")
				while (!browser.state().closedTabs) yield* Effect.yieldNow
				expect(browser.activeTabId()).toBeNull()
				browser.runUserAction("UndoSidebar", "Ui")
				const page = browser.contentsOf(browser.activeTabId()!)!
				expect(browser.state().tabs[0]?.url).toBe("https://last.example/")
				expect(
					memory.commands.filter((cmd) => cmd.op === "focus" && cmd.id === page.id),
				).toHaveLength(1)
			}),
		{ desktop: { platform: "darwin" } },
	))

it.each(["UndoSidebar", "ReopenClosedTab"] as const)(
	"brings a closed Pinned tab back to its folder with its name by %s",
	(action) =>
		withBrowser(
			(browser) =>
				Effect.sync(() => {
					const [first, second, loose] = ["first", "second", "loose", "last"].map((name) =>
						browser.openTab(`https://${name}.example/`, true, "Pinned"),
					)
					browser.runUserAction("NewFolder", "Ui")
					const folder = browser.state().folders[0]!.id
					browser.run({ _tag: "RenameFolder", id: folder, name: "Reading" })
					browser.run({ _tag: "MovePinnedTab", id: first!, folder, index: 0 })
					browser.run({ _tag: "MovePinnedTab", id: second!, folder, index: 1 })
					browser.run({ _tag: "RenameTab", id: first!, name: "News" })
					const rows = () =>
						browser
							.state()
							.tabs.map(({ url, zone, folder, name }) => ({ url, zone, folder, name }))
					const before = rows()
					// The first in its folder, and the one just past the folder's end.
					for (const id of [first, loose]) {
						browser.run({ _tag: "RemoveTab", id: id! })
						expect(rows()).toHaveLength(before.length - 1)
						browser.runUserAction(action, "Ui")
						expect(rows()).toEqual(before)
					}
				}),
			{ desktop: { platform: "darwin" } },
		),
)
