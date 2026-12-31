/**
 * Each profile's tabs, as `sidebar.json` and `closed-tabs.json` keep them (`tabs.ts`): written when they
 * changed, and opened again, asleep, at launch, with their groups, splits and Pinned folders.
 */
import {
	FolderId,
	GroupId,
	MAX_SPLIT_TABS,
	normalSizes,
	SplitId,
	type SplitOrientation,
	type TabGroup,
	TabId,
	type TabZone,
} from "@bark/protocol"
import { Effect, FiberSet } from "effect"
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
import { savedOfTree, treeOfSaved } from "@bark/browser-state/pinned"
import { savedClosedTabs, savedHistory, savedPaletteMemory, savedTabs } from "./saved.ts"
import { type makeSnapshots, SNAPSHOT_DIR, unusedSnapshots } from "./snapshots.ts"
import { Storage } from "./storage.ts"
import {
	isSavedTab,
	type SavedClosedTab,
	type SavedPin,
	type SavedTab,
	trimHistory,
} from "@bark/browser-state/tabs"
import { makeSessionWriter } from "./session-writes.ts"
import type { Pin } from "./pinned-page.ts"
import { type ChangeSet, MAIN_WINDOW, selectedIn, type SidebarState } from "@bark/browser-state"
import { withRestored } from "@bark/browser-state/groups"

/** A pin as the files keep it: `landed` only when the pin redirected somewhere else. */
const savedPinOf = ({ url, title, favicon, landed }: Pin): SavedPin =>
	landed === null ? { url, title, favicon } : { url, title, favicon, landed }

/**
 * How long `history.json` waits for visits the profile's journal already holds. A launch reads the pages,
 * titles, times and counts from the journal and only the icons from this file, and writing it is writing up to
 * 5,000 pages whole: a crash in between costs the icons first seen since, until their pages are next visited.
 */
const JOURNALED_HISTORY_MS = 30 * 60_000

export interface TabPersistenceOptions {
	/** Every profile; the Private one's tabs are kept in memory alone. */
	readonly profiles: ReadonlyArray<Profile>
	/** Every profile's tabs. */
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	/** Whether the window is closing or gone: what its pages were was saved as it started to close. */
	readonly tearingDown: () => boolean
	readonly groupOf: (tab: TabId) => TabGroup | undefined
	readonly groups: () => ReadonlyArray<TabGroup>
	readonly setGroups: (groups: ReadonlyArray<TabGroup>) => void
	readonly addTab: (owner: Profile, zone: TabZone, page: SleepingTab, index: number) => OpenTab
	readonly snapshots: ReturnType<typeof makeSnapshots>
	/** Runs immediate profile saves under the browser's quit-holding write set, when provided. */
	readonly trackSave?: (effect: Effect.Effect<boolean>) => void
}

export const makeTabPersistence = Effect.fnUntraced(function* ({
	profiles,
	tabs,
	tearingDown,
	groupOf,
	groups: currentGroups,
	setGroups,
	addTab,
	snapshots,
	trackSave,
}: TabPersistenceOptions) {
	const storage = yield* Storage
	const runFork = yield* FiberSet.makeRuntime()

	/**
	 * Set while the saved tabs are opened at launch. Until every profile's are open, a write would
	 * save a profile not restored yet as empty, before it is read.
	 */
	let restoring = true

	const sidebarText = (each: SidebarState, pinsOnly = false) => {
		const keep = (id: TabId, zone: TabZone, folder: FolderId | undefined): SavedTab | undefined => {
			const open = tabs.get(id)
			// Another profile's Favorite is not this one's to recover.
			if (open === undefined || (pinsOnly && open.shared)) return undefined
			let tab: SavedTab = {
				url: urlOf(open),
				zone,
				title: titleOf(open),
				favicon: open.favicon,
			}
			if (zone === "Favorite" && open.favoriteKey) tab = { ...tab, favoriteKey: open.favoriteKey }
			if (zone === "Favorite" && open.shared) {
				tab = { ...tab, sharedFrom: open.shared.from }
				if (open.shared.returnToToday) tab = { ...tab, returnToToday: true }
			}
			if (open.syncId !== undefined) tab = { ...tab, syncId: open.syncId }
			// The Archive counts how long a Today tab went unseen, across launches too.
			if (zone === "Today") tab = { ...tab, lastShown: open.lastShown }
			// When it was last on screen, `null` if never, so closing a pinned tab after a relaunch still
			// shows the one used before it.
			tab = { ...tab, shownAt: open.shownAt }
			if (selectedIn(each, MAIN_WINDOW) === id) tab = { ...tab, active: true }
			if (folder !== undefined) tab = { ...tab, folder }
			const name = nameOf(open, zone)
			if (name !== null) tab = { ...tab, name }
			// A Favorite or Pinned tab comes back pinned to the same page, wherever it was.
			if (zone !== "Today" && open.pin !== null) tab = { ...tab, pin: savedPinOf(open.pin) }
			// Back and Forward come back too; a tab on its first page has nothing more to keep.
			const history = pinsOnly ? null : historyOf(open)
			const trimmed = history === null || history.entries.length < 2 ? undefined : trimHistory(history)
			if (trimmed !== undefined) tab = { ...tab, history: trimmed }
			// A split comes back as one; Favorites are never in one.
			const split = each.splits.find((candidate) => candidate.tabs.includes(id))
			const size = split?.sizes[split.tabs.indexOf(id)]
			if (zone !== "Favorite" && split !== undefined && size !== undefined)
				tab = { ...tab, split: { id: split.id, size, orientation: split.orientation } }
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
			...(pinsOnly ? [] : keepZone("Today")),
		]
		return savedTabs.write(kept)
	}
	const closedText = (each: Profile) =>
		savedClosedTabs.write(
			each.closed.map(({ url, title, favicon, zone, index, history, pin }) => {
				let tab: SavedClosedTab = { url, zone, index }
				if (title !== undefined) tab = { ...tab, title }
				if (favicon !== undefined) tab = { ...tab, favicon }
				if (pin !== undefined && pin !== null) tab = { ...tab, pin: savedPinOf(pin) }
				const trimmed = history === null ? undefined : trimHistory(history)
				if (trimmed !== undefined) tab = { ...tab, history: trimmed }
				return tab
			}),
		)

	const makeWriters = Effect.fnUntraced(function* (owner: Profile) {
		const present = () => !tearingDown() && profiles.includes(owner)
		const enabled = () => !restoring && present()
		// History is loaded before registration and can change while other profiles are restoring.
		const history = yield* makeSessionWriter(
			storage,
			join(owner.dir, savedHistory.name),
			() => savedHistory.write(owner.history),
			present,
			2000,
			JOURNALED_HISTORY_MS,
		)
		const palette = yield* makeSessionWriter(
			storage,
			join(owner.dir, savedPaletteMemory.name),
			() => savedPaletteMemory.write(owner.palette),
			present,
			2000,
		)
		const sidebar = yield* makeSessionWriter(
			storage,
			join(owner.dir, savedTabs.name),
			() => sidebarText(owner),
			enabled,
		)
		const closed = yield* makeSessionWriter(
			storage,
			join(owner.dir, savedClosedTabs.name),
			() => closedText(owner),
			enabled,
		)
		// Keep the first snapshot of a burst so deleting a folder preserves all its children.
		let recoveryText: string | undefined
		const recovery = yield* makeSessionWriter(
			storage,
			join(owner.dir, "pinned-recovery.json"),
			() => recoveryText ?? "[]",
			() => enabled() && recoveryText !== undefined,
		)
		const preserve = (before: SidebarState) => {
			if (recovery.pending()) return
			// Closing a page opened from another profile's Favorite loses no pin of this one's.
			const pins = new Set(owner.order.flatMap(({ id, zone }) => (zone === "Today" ? [] : [id])))
			const lost = before.order.filter(({ id, zone }) => zone !== "Today" && !pins.has(id))
			if (lost.every(({ id }) => tabs.get(id)?.shared)) return
			recoveryText = sidebarText(before, true)
			recovery.changed()
		}
		return { sidebar, closed, history, palette, recovery, preserve }
	})
	const writers = new WeakMap<Profile, Effect.Success<ReturnType<typeof makeWriters>>>()
	const register = Effect.fnUntraced(function* (owner: Profile) {
		if (!owner.private) writers.set(owner, yield* makeWriters(owner))
	})
	const changed = (owner: Profile, changes?: ChangeSet) => {
		if (restoring || tearingDown()) return
		const files = writers.get(owner)
		if (changes?.pinsBefore) files?.preserve(changes.pinsBefore)
		if (!changes || changes.tabs) files?.sidebar.changed()
		if (changes?.closed) files?.closed.changed()
	}
	const flush = () => {
		for (const profile of profiles) {
			const files = writers.get(profile)
			files?.recovery.flush()
			files?.sidebar.flush()
			files?.closed.flush()
			if (files?.history.pending()) files.history.flush()
			if (files?.palette.pending()) files.palette.flush()
		}
	}

	/** Opens the profile's saved tabs, asleep, and its closed tabs, as they were written. */
	const restore = Effect.fnUntraced(function* (each: Profile) {
		let whole = false
		const text = yield* storage.load(join(each.dir, savedTabs.name), (contents) => {
			const status = savedTabs.readable(contents)
			whole = status === "Whole"
			return status
		})
		const saved = savedTabs.read(text)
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
		const splits = new Map<
			string,
			{ tabs: Array<TabId>; sizes: Array<number>; orientation: SplitOrientation }
		>()
		/** The tab the profile showed when it was saved, or else its first: the one it shows again. */
		let first: TabId | undefined
		let marked: TabId | undefined
		const entries = saved.map((entry) => {
			if (!isSavedTab(entry)) return entry
			// A tab saved before pins is pinned to the page it was saved on (`pinIn`).
			const pin =
				entry.pin === undefined ? undefined : { ...entry.pin, landed: entry.pin.landed ?? null }
			const open = addTab(each, entry.zone, { ...entry, pin }, Infinity)
			if (entry.favoriteKey) open.favoriteKey = entry.favoriteKey
			if (entry.sharedFrom)
				open.shared = { from: entry.sharedFrom, returnToToday: entry.returnToToday ?? false }
			if (entry.syncId !== undefined) open.syncId = entry.syncId
			if (entry.lastShown !== undefined) open.lastShown = entry.lastShown
			// Only Today tabs keep when they were seen; a Favorite or Pinned tab is not seen this launch until
			// it is, so the palette lists it after the tabs that were. Its time is left alone for sleep.
			else if (entry.zone !== "Today") open.unseen = true
			// A file from before `shownAt` counts a Today tab as used when it was last on screen.
			open.shownAt = entry.shownAt === undefined ? (entry.lastShown ?? null) : entry.shownAt
			// It wakes where it was, with its Back and Forward.
			if (entry.history !== undefined)
				open.history = { entries: [...entry.history.entries], index: entry.history.index }
			const tab = open.id
			first ??= tab
			if (entry.active === true) marked ??= tab
			// A Today tab's group comes back with it, its tabs in the order they were saved.
			if (entry.group !== undefined && entry.zone === "Today") {
				const { id, name, color, collapsed } = entry.group
				setGroups(
					withRestored(currentGroups(), { id: GroupId.make(id), name, color, collapsed }, tab),
				)
			}
			// A split comes back as one, its tabs in the order they were saved. Favorites are never in one.
			if (entry.split !== undefined && entry.zone !== "Favorite" && entry.group === undefined) {
				const split = splits.get(entry.split.id) ?? {
					tabs: [],
					sizes: [],
					orientation: entry.split.orientation ?? "Horizontal",
				}
				split.tabs.push(tab)
				split.sizes.push(entry.split.size)
				splits.set(entry.split.id, split)
			}
			return { kind: "Tab" as const, tab, zone: entry.zone, folder: entry.folder }
		})
		const restoredSplits = [...splits].flatMap(([id, split]) => {
			const kept = split.tabs.slice(0, MAX_SPLIT_TABS)
			const sizes = normalSizes(split.sizes.slice(0, kept.length), kept.length)
			return kept.length < 2
				? []
				: [{ id: SplitId.make(id), tabs: kept, sizes, orientation: split.orientation }]
		})
		writers.get(each)?.sidebar.restored(savedTabs.write(saved))
		const closed = savedClosedTabs.read(
			yield* storage.load(join(each.dir, savedClosedTabs.name), savedClosedTabs.readable),
		)
		const restoredClosed = closed.map(({ history, pin, ...tab }) => ({
			...tab,
			history: history === undefined ? null : { entries: [...history.entries], index: history.index },
			pin: pin === undefined ? null : { ...pin, landed: pin.landed ?? null },
		}))
		writers.get(each)?.closed.restored(savedClosedTabs.write(closed))
		each.dispatch({
			_tag: "Restore",
			window: MAIN_WINDOW,
			id: each.activeTabId ?? marked ?? first ?? null,
			state: {
				pinnedTree: treeOfSaved(entries),
				splits: restoredSplits,
				closed: restoredClosed,
			},
		})
		return whole
	})

	return {
		register,
		// Sync assigns durable ids even to unchanged tabs. Wait for older saves before writing them.
		checkpoint: Effect.suspend(() =>
			Effect.forEach(
				profiles.filter((owner) => !owner.private),
				(owner) => writers.get(owner)?.sidebar.checkpoint ?? Effect.succeed(false),
			).pipe(Effect.map((results) => results.every(Boolean))),
		),
		changed,
		/** `journaled` when the journal holds the change too, so this file need not have it soon. */
		historyChanged: (owner: Profile, journaled = false) => writers.get(owner)?.history.changed(journaled),
		paletteChanged: (owner: Profile) => writers.get(owner)?.palette.changed(),
		/** After deletion, persist owner.history now even if no historyChanged notification was sent. */
		flushHistory: (owner: Profile): boolean => writers.get(owner)?.history.flush(true) ?? false,
		cosmetic: (owner: Profile) => {
			if (!restoring && !tearingDown()) writers.get(owner)?.sidebar.changed(true)
		},
		flush,
		save: (owner: Profile) => {
			const files = writers.get(owner)
			if (files) {
				// The palette's picks too: clearing the history forgets the picks that led to it at once.
				const writeAll = Effect.all(
					[files.sidebar.save, files.closed.save, files.history.save, files.palette.save],
					{ discard: true },
				).pipe(Effect.as(true))
				if (trackSave !== undefined) trackSave(writeAll)
				else void runFork(writeAll)
			}
		},
		restore,
		/** Every profile's tabs are open: from now on they are written as they change. */
		finishRestoring: () => {
			restoring = false
			for (const owner of profiles) changed(owner)
		},
	}
})
