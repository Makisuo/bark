import { findFolder, parentOf } from "@bark/browser-state/pinned"
import { MAX_CLOSED_TABS, placeInZone } from "@bark/browser-state/tabs"
import type { FolderId, TabId, TabZone } from "@bark/protocol"
import type { OpenTab, Profile } from "../browser-model.ts"

export interface LeftPlace {
	readonly zone: TabZone
	readonly index: number
	readonly folder: FolderId | null
	readonly inFolder: number
}

export const leftPlace = (owner: Profile, id: TabId): LeftPlace | undefined => {
	const left = placeInZone(owner.order, id)
	if (!left) return undefined
	const folder = left.zone === "Pinned" ? (parentOf(owner.pinnedTree, id) ?? null) : null
	const siblings =
		folder === null ? owner.pinnedTree : (findFolder(owner.pinnedTree, folder)?.children ?? [])
	return {
		...left,
		folder,
		inFolder: Math.max(
			0,
			siblings.findIndex((node) => node.id === id),
		),
	}
}

export type TrackMove = (owner: Profile, ids: ReadonlyArray<TabId>, zone: TabZone, run: () => void) => void

interface Moved extends LeftPlace {
	id: TabId
	before: TabId | FolderId | undefined
	readonly name: string | null
	readonly pin: OpenTab["pin"]
}

const siblingsOf = (owner: Profile, { zone, folder }: LeftPlace) => {
	if (zone !== "Pinned") return owner.order.filter((row) => row.zone === zone)
	return folder === null ? owner.pinnedTree : (findFolder(owner.pinnedTree, folder)?.children ?? [])
}

interface Move {
	readonly sequence: number
	readonly rows: ReadonlyArray<Moved>
}

type Closed = Profile["closed"][number]

/** Only the profile's existing closed stack owns page data. A close disappears from Undo as soon as
 * ⇧⌘T consumes it, history is cleared or it falls off the stack. One archive has one sequence number. */
export const makeSidebarUndo = (tabs: ReadonlyMap<TabId, OpenTab>) => {
	let sequence = 0
	const closes = new WeakMap<
		Closed,
		{ sequence: number; id: TabId; name: string | null; place: LeftPlace | undefined }
	>()
	const moves = new WeakMap<Profile, Array<Move>>()

	const trackMove: TrackMove = (owner, ids, zone, run) => {
		// A split moves as one row, except when a pane leaves it to become a Favorite.
		const moving = new Set(ids)
		if (zone !== "Favorite") {
			for (const split of owner.splits) {
				if (!split.tabs.some((id) => moving.has(id))) continue
				for (const id of split.tabs) moving.add(id)
			}
		}
		const rows = owner.order.flatMap(({ id }) => {
			if (!moving.has(id)) return []
			const tab = tabs.get(id)
			const place = leftPlace(owner, id)
			if (!tab || tab.shared || !place) return []
			const at = place.zone === "Pinned" ? place.inFolder : place.index
			const before = siblingsOf(owner, place)[at + 1]?.id
			return [{ id, before, name: tab.name, pin: tab.pin, ...place }]
		})
		run()
		if (
			!rows.some((row) => {
				const now = leftPlace(owner, row.id)
				return (
					now &&
					(row.zone !== now.zone ||
						row.index !== now.index ||
						row.folder !== now.folder ||
						row.inFolder !== now.inFolder)
				)
			})
		)
			return
		const stack = moves.get(owner) ?? []
		stack.push({ sequence: ++sequence, rows })
		if (stack.length > MAX_CLOSED_TABS) stack.shift()
		moves.set(owner, stack)
	}

	// Reopening allocates a fresh tab ID. Older moves can refer to the closed
	// tab either as the tab that moved or as its next sibling. Returns what the closed
	// stack does not keep: the tab's name, and its place among a folder's tabs.
	const reopened = (owner: Profile, closed: Closed, id: TabId) => {
		const previous = closes.get(closed)
		if (!previous) return
		for (const move of moves.get(owner) ?? [])
			for (const row of move.rows) {
				if (row.id === previous.id) row.id = id
				if (row.before === previous.id) row.before = id
			}
		return previous
	}

	const undo = (owner: Profile, reopen: (focus: boolean) => void, restore: (row: Moved) => void) => {
		const stack = moves.get(owner)
		const lastClose = () => {
			const closed = owner.closed.at(-1)
			return closed && closes.get(closed)
		}
		const batch = lastClose()?.sequence
		while (stack?.length) {
			const move = stack.at(-1)
			if (!move || (batch !== undefined && move.sequence < batch)) break
			stack.pop()
			const rows = move.rows.filter(({ id }) => tabs.get(id)?.profile === owner)
			if (!rows.length) continue
			// Moving the first pane changes the zone of the whole split. Restore every
			// pin's metadata while all panes are still in Today.
			for (const row of rows) {
				const tab = tabs.get(row.id)
				if (tab && row.zone !== "Today" && placeInZone(owner.order, row.id)?.zone === "Today") {
					tab.name = row.name
					tab.pin = row.pin
				}
			}
			// Restore from the bottom up so the next sibling is already in place, even
			// when several selected tabs moved together or a new tab opened above them.
			const restored = new Set<TabId>()
			for (const row of rows.reverse()) {
				if (restored.has(row.id)) continue
				const together = owner.splits.find((split) => split.tabs.includes(row.id))?.tabs ?? [row.id]
				for (const id of together) restored.add(id)
				const siblings = siblingsOf(owner, row).filter(
					(each) => !together.some((id) => id === each.id),
				)
				const at =
					row.before === undefined
						? siblings.length
						: siblings.findIndex((each) => each.id === row.before)
				restore(at < 0 ? row : { ...row, index: at, inFolder: at })
			}
			return
		}
		if (batch === undefined) return
		// Only a single restore takes focus. Count what remains, since ⇧⌘T
		// may already have reopened some of the tabs from this batch.
		const previous = owner.closed.at(-2)
		const single = !previous || closes.get(previous)?.sequence !== batch
		while (lastClose()?.sequence === batch) reopen(single)
	}

	return {
		sequence: () => sequence,
		available: (owner: Profile) => {
			const closed = owner.closed.at(-1)
			return (
				(closed !== undefined && closes.has(closed)) ||
				(moves
					.get(owner)
					?.some((move) => move.rows.some(({ id }) => tabs.get(id)?.profile === owner)) ??
					false)
			)
		},
		trackMove,
		reopened,
		undo,
		batch: () => ++sequence,
		/** Call before the tab leaves the sidebar, while its place and name can still be read. */
		closed: (owner: Profile, closed: Closed, id: TabId, batch = ++sequence) =>
			closes.set(closed, {
				sequence: batch,
				id,
				name: tabs.get(id)?.name ?? null,
				place: leftPlace(owner, id),
			}),
	}
}
