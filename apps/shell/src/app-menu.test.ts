import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import { actionAvailable, actionOf, actionSupported, APP_MENUS } from "@bark/protocol"
import type { MenuItem } from "@bark/engine/desktop"
import { withBrowser } from "./engine/portable/test-browser.ts"
import { appMenuOf, type AppMenuRuns, drawnAppMenu, installAppMenu, type NativeMenuItem } from "./app-menu.ts"

/** Every item, in submenus too. */
const everyItem = (items: ReadonlyArray<NativeMenuItem>): ReadonlyArray<NativeMenuItem> =>
	items.flatMap((item) => (item.kind === "submenu" ? [item, ...everyItem(item.items)] : [item]))

/** Whether a separator is at either end of `items` or beside another, at any depth. */
const straySeparator = (items: ReadonlyArray<NativeMenuItem>): boolean =>
	items.some(
		(item, at) =>
			(item.kind === "separator" &&
				(at === 0 || at === items.length - 1 || items[at - 1]?.kind === "separator")) ||
			(item.kind === "submenu" && straySeparator(item.items)),
	)

/** Every row a person can choose, by the menus it is under. */
const choices = (items: ReadonlyArray<MenuItem>, under = ""): ReadonlyMap<string, () => void> =>
	new Map(
		items.flatMap((item) =>
			item._tag === "Submenu"
				? [...choices(item.items, `${under}${item.label} > `)]
				: item._tag === "Action"
					? [[under + item.label, item.run] as const]
					: [],
		),
	)

describe("The drawn app menu", () => {
	it("has every menu under one button, the Bark menu's items among them, and runs what is chosen", () =>
		withBrowser((browser) =>
			Effect.sync(() => {
				const ran: Array<string> = []
				const runs: AppMenuRuns = {
					action: (id) => void ran.push(id),
					select: (target, index) => void ran.push(`${target} ${index}`),
					minimize: () => void ran.push("minimize"),
					zoom: () => void ran.push("zoom"),
					quit: () => void ran.push("quit"),
					extension: (id) => void ran.push(`extension ${id}`),
				}
				const all = drawnAppMenu(browser.state(), null, runs)
				expect(all.map((item) => (item._tag === "Submenu" ? item.label : item._tag))).toEqual([
					"File",
					"Edit",
					"View",
					"Profiles",
					"Tabs",
					"Archive",
					"Extensions",
					"Window",
					"Help",
				])
				const rows = choices(all)
				for (const row of [
					"File > New Tab",
					"File > Settings…",
					"File > Quit Bark",
					"Tabs > Go to Tab > Last Tab",
					"Window > Minimize",
				]) {
					expect([...rows.keys()]).toContain(row)
					rows.get(row)?.()
				}
				expect(ran).toEqual(["NewTab", "ShowSettings", "quit", "tab -1", "minimize"])
				// They act where the keyboard is, which is in the menu by then.
				for (const row of ["Edit > Cut", "Edit > Copy", "Edit > Paste", "File > Hide Bark"])
					expect(rows.has(row)).toBe(false)
			}),
		))

	it("opens one menu alone, with no separator left at either end or beside another", () =>
		withBrowser((browser) =>
			Effect.sync(() => {
				const idle = () => {}
				const runs = {
					action: idle,
					select: idle,
					extension: idle,
					minimize: idle,
					zoom: idle,
					quit: idle,
				}
				for (const menu of APP_MENUS) {
					const items = drawnAppMenu(browser.state(), menu, runs)
					expect(items.length, menu).toBeGreaterThan(0)
					const lines = items.map((item) => item._tag === "Separator")
					expect(lines[0] || lines.at(-1), menu).toBe(false)
					expect(
						lines.some((line, at) => line && lines[at - 1] === true),
						menu,
					).toBe(false)
				}
			}),
		))
})

describe("The macOS menu bar", () => {
	it("is Bark's menus, of the actions this host runs, with their shortcuts and whether they can run now", () =>
		withBrowser(
			(browser) =>
				Effect.sync(() => {
					const state = browser.state()
					const menus = appMenuOf(state)
					expect(menus.map(({ title }) => title)).toEqual([
						"Bark",
						"File",
						"Edit",
						"View",
						"Profiles",
						"Tabs",
						"Archive",
						"Extensions",
						"Window",
						"Help",
					])
					expect(menus.map(({ special }) => special ?? null)).toEqual([
						"app",
						null,
						null,
						null,
						null,
						null,
						null,
						null,
						"window",
						"help",
					])
					const actions = menus
						.flatMap(({ items }) => everyItem(items))
						.flatMap((item) => (item.kind === "action" ? [item] : []))
					expect(actions.length).toBeGreaterThan(40)
					for (const item of actions) {
						expect(actionSupported(item.action, state)).toBe(true)
						expect(item.enabled).toBe(actionAvailable(item.action, state))
						expect(item.shortcut).toBe(actionOf(item.action).shortcut)
					}
					const ids = actions.map(({ action }) => action)
					// What the host said it cannot do is in no menu.
					expect(ids).not.toContain("CheckForUpdates")
					expect(ids).not.toContain("OpenDevTools")
					expect(ids).not.toContain("ToggleAgentControl")
					expect(ids).not.toContain("InstallCommandLineTool")
					expect(menus.some(({ items }) => straySeparator(items))).toBe(false)
				}),
			{ desktop: { unsupported: ["Updates"] } },
		))

	it("goes to each profile from its place, the one on screen ticked", () =>
		withBrowser((browser) =>
			Effect.sync(() => {
				const state = browser.state()
				const profiles = appMenuOf(state)
					.flatMap(({ items }) => everyItem(items))
					.find((item) => item.kind === "submenu" && item.title === "Go to Profile")
				expect(profiles?.kind === "submenu" && profiles.items).toEqual(
					state.profiles.slice(0, 9).map((each, index) => ({
						kind: "select",
						target: "profile",
						index,
						title: each.name,
						shortcut: `⌃${index + 1}`,
						checked: each.id === state.activeProfileId,
					})),
				)
			}),
		))

	it("names an action as it is now: agent control turned on or off", () =>
		withBrowser((browser) =>
			Effect.sync(() => {
				const state = browser.state()
				const unsupported = (state.unsupported ?? []).filter((feature) => feature !== "AgentControl")
				const agentItem = (enabled: boolean) =>
					appMenuOf({ ...state, unsupported, agent: { ...state.agent, enabled } })
						.flatMap(({ items }) => everyItem(items))
						.find((item) => item.kind === "action" && item.action === "ToggleAgentControl")
				expect(agentItem(false)).toMatchObject({ title: "Turn On Agent Control" })
				expect(agentItem(true)).toMatchObject({ title: "Turn Off Agent Control" })
			}),
		))

	it("lists the profile's extensions by name with their icons, over adding and managing them", () =>
		withBrowser((browser) =>
			Effect.sync(() => {
				const extension = (id: string, name: string) => ({ id, name, version: "1", pinned: false })
				const state = {
					...browser.state(),
					extensions: [extension("reader", "Dark Reader"), extension("block", "Ad Block")],
				}
				const icons = (id: string) => (id === "reader" ? "cGljdHVyZQ==" : undefined)
				const menu = appMenuOf(state, icons).find(({ title }) => title === "Extensions")
				expect(menu?.items.slice(0, 3)).toEqual([
					{ kind: "extension", id: "block", title: "Ad Block" },
					{ kind: "extension", id: "reader", title: "Dark Reader", icon: "cGljdHVyZQ==" },
					{ kind: "separator" },
				])
				expect(menu?.items.at(-1)).toMatchObject({ kind: "action", action: "ManageExtensions" })

				const ran: Array<string> = []
				const idle = () => {}
				const drawn = choices(
					drawnAppMenu(state, "Extensions", {
						action: idle,
						select: idle,
						extension: (id) => void ran.push(id),
						minimize: idle,
						zoom: idle,
						quit: idle,
					}),
				)
				drawn.get("Dark Reader")?.()
				expect(ran).toEqual(["reader"])
			}),
		))

	it("sends an extension's icon with the menu, reading it once for each version", () =>
		withBrowser((browser) =>
			Effect.gen(function* () {
				const lines: Array<string> = []
				let read = 0
				let version = "1"
				let change = () => {}
				yield* installAppMenu(
					{
						state: () => ({
							...browser.state(),
							extensions: [{ id: "reader", name: "Dark Reader", version, pinned: false }],
						}),
						onChange: (listener) => {
							change = listener
							return () => {}
						},
						extensionIcon: () => {
							read += 1
							return new TextEncoder().encode("picture")
						},
					},
					(line) => void lines.push(line),
				)
				expect(lines).toHaveLength(1)
				expect(lines[0]).toContain(
					'{"kind":"extension","id":"reader","title":"Dark Reader","icon":"cGljdHVyZQ=="}',
				)
				change()
				expect(lines).toHaveLength(1)
				expect(read).toBe(1)
				version = "2"
				change()
				expect(read).toBe(2)
			}).pipe(Effect.scoped),
		))
})
