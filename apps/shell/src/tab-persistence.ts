/**
 * Each profile's tabs, as `tabs.json` and `closed-tabs.json` keep them (`tabs.ts`): written when they
 * changed, and opened again, asleep, at launch, with their groups, splits and Pinned folders.
 */
import {
	FolderId,
	GroupId,
	MAX_SPLIT_TABS,
	normalSizes,
	SplitId,
	type TabGroup,
	TabId,
	type TabZone,
} from "@bark/protocol"
import { Effect } from "effect"
import { join } from "node:path"
import {
	historyOf,
	nameOf,
	type OpenTab,
	type Profile,
	type SleepingTab,
	titleOf,
	urlOf,
} from "./browser-model.ts"
import { savedOfTree, treeOfSaved } from "./pinned.ts"
import { savedClosedTabs, savedTabs } from "./saved.ts"
import { type makeSnapshots, SNAPSHOT_DIR, unusedSnapshots } from "./snapshots.ts"
import { Storage } from "./storage.ts"
import { isSavedTab, type SavedClosedTab, type SavedTab, trimHistory } from "./tabs.ts"
import { makeTimer } from "./timers.ts"

/** The Favorites and Pinned tabs are written this long after the sidebar last changed. */
const TABS_SAVE_DELAY_MS = 1000

export interface TabPersistenceOptions {
	/** Every profile; the Private one's tabs are kept in memory alone. */
	readonly profiles: ReadonlyArray<Profile>
	/** Every profile's tabs. */
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	/** Writes a file in the background. */
	readonly write: (file: string, text: string) => void
	/** Whether the window is closing or gone: what its pages were was saved as it started to close. */
	readonly tearingDown: () => boolean
	readonly groupOf: (tab: TabId) => TabGroup | undefined
	readonly groups: () => ReadonlyArray<TabGroup>
	readonly setGroups: (groups: Array<TabGroup>) => void
	readonly addTab: (owner: Profile, zone: TabZone, page: SleepingTab, index: number) => OpenTab
	/** Brings the profile's Pinned tree and its order into step (`pinned.ts`). */
	readonly settlePinned: (owner: Profile) => void
	readonly snapshots: ReturnType<typeof makeSnapshots>
}

export const makeTabPersistence = Effect.fnUntraced(function* ({
	profiles,
	tabs,
	write,
	tearingDown,
	groupOf,
	groups: currentGroups,
	setGroups,
	addTab,
	settlePinned,
	snapshots,
}: TabPersistenceOptions) {
	const storage = yield* Storage
	const runFork = Effect.runForkWith(yield* Effect.context<never>())

	/**
	 * Set while the saved tabs are opened at launch. Until every profile's are open, a write would
	 * save a profile not restored yet as empty, before it is read.
	 */
	let restoring = true

	const tabsSave = yield* makeTimer

	/**
	 * Writes each profile's tabs when they changed since the last write. `flush`
	 * is how: in the background, or at once for the last write before the window or the browser goes.
	 */
	const save = (flush: (file: string, text: string) => void = write) => {
		tabsSave.cancel()
		// Once the window closes its pages are going: what they were was saved as it started to close.
		if (restoring || tearingDown()) return
		// The Private profile's tabs and closed tabs are kept in memory alone.
		for (const each of profiles.filter((candidate) => !candidate.private)) {
			const keep = (id: TabId, zone: TabZone, folder: FolderId | undefined): SavedTab | undefined => {
				const open = tabs.get(id)
				if (open === undefined) return undefined
				let tab: SavedTab = {
					url: urlOf(open),
					zone,
					title: titleOf(open),
					favicon: open.favicon,
				}
				// The Archive counts how long a Today tab went unseen, across launches too.
				if (zone === "Today") tab = { ...tab, lastShown: open.lastShown }
				if (each.activeTabId === id) tab = { ...tab, active: true }
				if (folder !== undefined) tab = { ...tab, folder }
				const name = nameOf(open, zone)
				if (name !== null) tab = { ...tab, name }
				// Back and Forward come back too; a tab on its first page has nothing more to keep.
				const history = historyOf(open)
				const trimmed =
					history === null || history.entries.length < 2 ? undefined : trimHistory(history)
				if (trimmed !== undefined) tab = { ...tab, history: trimmed }
				// A split comes back as one; Favorites are never in one.
				const split = each.splits.find((candidate) => candidate.tabs.includes(id))
				const size = split?.sizes[split.tabs.indexOf(id)]
				if (zone !== "Favorite" && split !== undefined && size !== undefined)
					tab = { ...tab, split: { id: split.id, size } }
				// So does a group, which holds Today tabs alone.
				const group = zone === "Today" ? groupOf(id) : undefined
				if (group !== undefined) {
					const { name, color, collapsed } = group
					tab = { ...tab, group: { id: group.id, name, color, collapsed } }
				}
				return tab
			}
			/** The zone's tabs in the sidebar's order, outside any folder. */
			const keepZone = (zone: TabZone) =>
				each.order.flatMap((placed) => {
					const saved = placed.zone === zone ? keep(placed.id, zone, undefined) : undefined
					return saved === undefined ? [] : [saved]
				})
			const kept = [
				...keepZone("Favorite"),
				...savedOfTree(each.pinnedTree, (id, folder) => keep(id, "Pinned", folder)),
				// Today's tabs, newest first, as the sidebar shows them.
				...keepZone("Today"),
			]
			const snapshot = savedTabs.write(kept)
			if (snapshot !== each.savedSnapshot) {
				each.savedSnapshot = snapshot
				flush(join(each.dir, savedTabs.name), snapshot)
			}
			const closed = savedClosedTabs.write(
				each.closed.map(({ url, title, favicon, zone, index, history }) => {
					let tab: SavedClosedTab = { url, zone, index }
					if (title !== undefined) tab = { ...tab, title }
					if (favicon !== undefined) tab = { ...tab, favicon }
					const trimmed = history === null ? undefined : trimHistory(history)
					if (trimmed !== undefined) tab = { ...tab, history: trimmed }
					return tab
				}),
			)
			if (closed !== each.closedSnapshot) {
				each.closedSnapshot = closed
				flush(join(each.dir, savedClosedTabs.name), closed)
			}
		}
	}

	const saveTabs = Effect.sync(() => save())

	/** Opens the profile's saved tabs, asleep, and its closed tabs, as they were written. */
	const restore = Effect.fnUntraced(function* (each: Profile) {
		const saved = savedTabs.read(yield* storage.load(join(each.dir, savedTabs.name), savedTabs.readable))
		// The snapshots its tabs left last time, which they show as they wake; those of tabs gone since go.
		const snapshotDir = join(each.dir, SNAPSHOT_DIR)
		const snapshotNames = yield* storage.list(snapshotDir)
		const unused = unusedSnapshots(
			snapshotNames,
			saved.flatMap((entry) => (isSavedTab(entry) ? [entry.url] : [])),
		)
		snapshots.found(
			each.dir,
			snapshotNames.filter((name) => !unused.includes(name)),
		)
		for (const name of unused) void runFork(storage.remove(join(snapshotDir, name)))
		const splits = new Map<string, { tabs: Array<TabId>; sizes: Array<number> }>()
		/** The tab the profile showed when it was saved, or else its first: the one it shows again. */
		let first: TabId | undefined
		let marked: TabId | undefined
		const entries = saved.map((entry) => {
			if (!isSavedTab(entry)) return entry
			const open = addTab(each, entry.zone, entry, Infinity)
			if (entry.lastShown !== undefined) open.lastShown = entry.lastShown
			// It wakes where it was, with its Back and Forward.
			if (entry.history !== undefined)
				open.history = { entries: [...entry.history.entries], index: entry.history.index }
			const tab = open.id
			first ??= tab
			if (entry.active === true) marked ??= tab
			// A Today tab's group comes back with it, its tabs in the order they were saved.
			if (entry.group !== undefined && entry.zone === "Today") {
				const { id, name, color, collapsed } = entry.group
				const groups = currentGroups()
				const known = groups.find((group) => group.id === id)
				setGroups(
					known === undefined
						? [...groups, { id: GroupId.make(id), name, color, collapsed, tabs: [tab] }]
						: groups.map((group) =>
								group === known ? { ...group, tabs: [...group.tabs, tab] } : group,
							),
				)
			}
			// A split comes back as one, its tabs in the order they were saved. Favorites are never in one.
			if (entry.split !== undefined && entry.zone !== "Favorite" && entry.group === undefined) {
				const split = splits.get(entry.split.id) ?? { tabs: [], sizes: [] }
				split.tabs.push(tab)
				split.sizes.push(entry.split.size)
				splits.set(entry.split.id, split)
			}
			return { kind: "Tab" as const, tab, zone: entry.zone, folder: entry.folder }
		})
		each.splits = [...splits].flatMap(([id, split]) => {
			const kept = split.tabs.slice(0, MAX_SPLIT_TABS)
			const sizes = normalSizes(split.sizes.slice(0, kept.length), kept.length)
			return kept.length < 2 ? [] : [{ id: SplitId.make(id), tabs: kept, sizes }]
		})
		each.pinnedTree = treeOfSaved(entries)
		settlePinned(each)
		each.savedSnapshot = savedTabs.write(saved)
		const closed = savedClosedTabs.read(
			yield* storage.load(join(each.dir, savedClosedTabs.name), savedClosedTabs.readable),
		)
		each.closed = closed.map(({ history, ...tab }) => ({
			...tab,
			history: history === undefined ? null : { entries: [...history.entries], index: history.index },
		}))
		each.closedSnapshot = savedClosedTabs.write(closed)
		each.activeTabId ??= marked ?? first ?? null
	})

	return {
		save,
		/** Writes the tabs a moment from now, unless a write already waits. */
		saveSoon: () => tabsSave.startIfIdle(TABS_SAVE_DELAY_MS, saveTabs),
		restore,
		/** Every profile's tabs are open: from now on they are written as they change. */
		finishRestoring: () => {
			restoring = false
		},
	}
})
