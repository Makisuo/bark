/**
 * What changes above a part leaves what is in it alone where that is drawn as it was (`keepsWithin`). However
 * the window came to a state, it must hold the very tree a new window draws of it.
 */
import { type BrowserState, FolderId, ProfileId, TabId } from "@bark/protocol"
import { Effect, Queue } from "effect"
import { expect, it } from "vitest"
import { TestShell, testShell } from "../test-shell.ts"
import { sidebar } from "./fixture.ts"
import type { Patch } from "./Host.ts"
import { mountShell } from "./Shell.ts"
import type { Item } from "./Wire.ts"

/** What a part says of a move on its way, not of how it is drawn at rest. */
const MOVING = new Set(["glide", "settle", "origin", "position", "panes", "span"])
/** Attributes that name another part by its id, which no two windows share. */
const POINTERS = new Set(["dragSource", "labelledBy", "describedBy", "activeDescendant"])

/** The tree the native side holds after the patches so far, written out without its ids. */
const nativeTree = () => {
	const items = new Map<number, Item>()
	const write = (id: number, depth: number): string => {
		const item = items.get(id)
		if (item === undefined) return ""
		const attrs = Object.entries(item.attrs)
			// A part whose last handler went says it hears nothing, as one that never had any says by leaving it out.
			.filter(([name, value]) => !MOVING.has(name) && !(name === "events" && value === ""))
			.map(([name, value]) => (POINTERS.has(name) ? name : `${name}=${value}`))
			.toSorted()
		const line = `${"  ".repeat(depth)}${item.tag} ${item.text ?? ""} ${attrs.join(" | ")}\n`
		return line + item.children.map((child) => write(child, depth + 1)).join("")
	}
	return {
		apply: (patch: Patch) => {
			for (const id of patch.drop) items.delete(id)
			for (const item of patch.put) items.set(item.id, item)
		},
		text: () => write(0, 0),
	}
}

const window = Effect.gen(function* () {
	const shell = yield* TestShell
	const patches = yield* Queue.unbounded<Patch>()
	const tree = nativeTree()
	yield* mountShell((patch) => {
		tree.apply(patch)
		Queue.offerUnsafe(patches, patch)
	})
	return {
		show: (state: BrowserState) =>
			Effect.gen(function* () {
				yield* shell.state(state)
				// The state goes through the stream, the model and the render, each a turn of its own.
				for (let turn = 0; turn < 20; turn++) yield* Effect.yieldNow
				yield* Queue.clear(patches)
			}),
		text: tree.text,
	}
})

const NAMES = ["one", "two", "three"]
/** Three profiles with Favorites, a folder of Pinned tabs and Today tabs each. */
const profiled = () => {
	const base = sidebar(12)
	const [profile] = base.profiles
	if (!profile) throw new Error("Missing the fixture's profile")
	const profiles = NAMES.map((name) => ({
		...profile,
		id: ProfileId.make(name),
		name,
		activeTabId: TabId.make(`${name}-0`),
		tabs: base.tabs.map((tab, at) => ({
			...tab,
			id: TabId.make(`${name}-${tab.id}`),
			zone: at < 3 ? ("Favorite" as const) : at < 7 ? ("Pinned" as const) : ("Today" as const),
			folder: at === 4 || at === 5 ? FolderId.make(`${name}-folder`) : null,
		})),
	}))
	const folders = profiles.map(({ id, name }) => ({
		id: FolderId.make(`${name}-folder`),
		profile: id,
		name: "Folder",
		parent: null,
		at: 1,
		collapsed: false,
	}))
	return { ...base, profiles, folders }
}

const seeded = (seed: number) => () => {
	seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
	return seed / 2_147_483_648
}

// The last three once left the open tab in a folder without its mark for the list to scroll to.
it.each([1, 2, 3, 4, 115, 147, 156])("draws a state alike however the window came to it (seed %i)", (seed) =>
	Effect.gen(function* () {
		const random = seeded(seed)
		const pick = <A>(from: ReadonlyArray<A>): A => {
			const found = from[Math.floor(random() * from.length)]
			if (found === undefined) throw new Error("Nothing to pick from")
			return found
		}
		let { profiles, folders, ...rest } = profiled()
		let on = "one"
		const state = (): BrowserState => {
			const active = profiles.find((each) => each.id === on)
			if (active === undefined) throw new Error("No such profile")
			return {
				...rest,
				profiles,
				folders,
				activeProfileId: active.id,
				tabs: active.tabs,
				activeTabId: active.activeTabId,
			}
		}
		const editTab = (change: (tab: BrowserState["tabs"][number]) => BrowserState["tabs"][number]) => {
			const [name, at] = [pick(NAMES), Math.floor(random() * 12)]
			profiles = profiles.map((each) =>
				each.name === name
					? { ...each, tabs: each.tabs.map((tab, i) => (i === at ? change(tab) : tab)) }
					: each,
			)
		}
		const steps: ReadonlyArray<() => void> = [
			() => (on = pick(NAMES)),
			() => (on = pick(NAMES)),
			() => (on = pick(NAMES)),
			() => {
				const [name, id] = [pick(NAMES), Math.floor(random() * 12)]
				profiles = profiles.map((each) =>
					each.name === name ? { ...each, activeTabId: TabId.make(`${name}-${id}`) } : each,
				)
			},
			() => editTab((tab) => ({ ...tab, loading: !tab.loading })),
			() => editTab((tab) => ({ ...tab, title: `Title ${Math.floor(random() * 100)}` })),
			() => {
				const id = pick(folders).id
				folders = folders.map((each) =>
					each.id === id ? { ...each, collapsed: !each.collapsed } : each,
				)
			},
			() => {
				const name = pick(NAMES)
				profiles = profiles.map((each) =>
					each.name === name ? { ...each, pinnedCollapsed: !each.pinnedCollapsed } : each,
				)
			},
			() => (rest = { ...rest, themeId: pick(rest.themes).id }),
			() => (rest = { ...rest, appearance: rest.appearance === "Dark" ? "Light" : "Dark" }),
			() => (rest = { ...rest, addressBar: pick(["Sidebar", "TopBar", "Unified"] as const) }),
			() => (rest = { ...rest, sidebarWidth: 200 + Math.floor(random() * 200) }),
			() => (rest = { ...rest, sidebarVisible: !rest.sidebarVisible }),
		]
		const kept = yield* window.pipe(Effect.provide(testShell()))
		yield* kept.show(state())
		for (let step = 0; step < 60; step++) {
			pick(steps)()
			yield* kept.show(state())
			if (step % 6 !== 5) continue
			const fresh = yield* window.pipe(Effect.provide(testShell()))
			yield* fresh.show(state())
			const [was, is] = [kept.text().split("\n"), fresh.text().split("\n")]
			expect(is.length).toBeGreaterThan(100)
			expect(was.length, `parts after step ${step}`).toBe(is.length)
			expect(
				was.filter((line, at) => line !== is[at]),
				`parts drawn otherwise after step ${step}`,
			).toEqual([])
		}
	}).pipe(Effect.scoped, Effect.runPromise),
)
