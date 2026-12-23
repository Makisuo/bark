/** Moving tabs across profiles reopens pages under the destination session. Only the original
 * Favorite participates in the shared grid. Each other profile owns its own local copy. */
import type { BrowserAction } from "@bark/browser-state"
import { arrangeFavorites } from "@bark/browser-state/favorites"
import type { LayoutPrefs } from "@bark/browser-state/layout-prefs"
import { parentOf } from "@bark/browser-state/pinned"
import type { Placed } from "@bark/browser-state/tabs"
import type { TabId, TabZone } from "@bark/protocol"
import { randomUUID } from "node:crypto"
import { type OpenTab, type Profile, type SleepingTab, titleOf, urlOf } from "../browser-model.ts"
import type { TrackMove } from "./sidebar-undo.ts"

export interface PressedChoice {
	readonly id: TabId
	readonly shown: TabId
	readonly replaced: TabId
	readonly undo?: () => void
}

interface MovementOptions {
	readonly trackMove: TrackMove
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	readonly profiles: ReadonlyArray<Profile>
	readonly current: () => Profile
	readonly prefs: () => LayoutPrefs
	readonly changeLayout: (patch: Partial<LayoutPrefs>) => boolean
	readonly isRestored: () => boolean
	readonly placeOf: (id: TabId) => Placed | undefined
	readonly splitWith: (id: TabId) => Profile["splits"][number] | undefined
	readonly grouped: (id: TabId) => boolean
	readonly changed: (owner: Profile) => void
	readonly showTabs: () => void
	readonly publish: () => void
	readonly now: () => number
	readonly confirm: (message: string, detail: string, move: () => void) => void
	readonly clearRename: (id: TabId) => void
	readonly rememberPress: (choice: PressedChoice | null) => void
	readonly addTab: (
		owner: Profile,
		zone: TabZone,
		page: SleepingTab,
		index: number,
		shared: OpenTab["shared"],
	) => OpenTab
	readonly openTab: (owner: Profile, url: string, activate: boolean, zone: TabZone) => OpenTab
	readonly select: (id: TabId) => void
	readonly close: (id: TabId, reopenable: boolean) => void
	readonly closeAll: (ids: ReadonlyArray<TabId>, reopenable: boolean) => void
	readonly closeAsking: (id: TabId) => void
}

export const makeTabMovement = ({
	tabs,
	profiles,
	current,
	prefs,
	changeLayout,
	isRestored,
	placeOf,
	splitWith,
	grouped,
	changed,
	showTabs,
	publish,
	now,
	confirm,
	clearRename,
	rememberPress,
	trackMove,
	addTab,
	openTab,
	select,
	close,
	closeAll,
	closeAsking,
}: MovementOptions) => {
	/** Whether the profile on screen shows the other regular profiles' Favorites with its own. */
	const sharesFavorites = () => prefs().shareFavorites && !current().private

	const sharedGrid = (first?: Profile) => {
		const owners = first ? [first, ...profiles.filter((owner) => owner !== first)] : profiles
		const favorites = owners.flatMap((owner) =>
			owner.private
				? []
				: owner.order.flatMap(({ id, zone }) => {
						const open = zone === "Favorite" ? tabs.get(id) : undefined
						return open && !open.shared ? [open] : []
					}),
		)
		return arrangeFavorites(favorites, prefs().favoriteOrder)
	}

	const favoriteKeyOf = (open: OpenTab) => {
		if (open.favoriteKey === undefined) {
			open.favoriteKey = randomUUID()
			changed(open.profile)
		}
		return open.favoriteKey
	}

	const moveAcross = (
		ids: ReadonlyArray<TabId>,
		target: Profile,
		land: (moved: ReadonlyArray<TabId>) => void = () => {},
		placed = false,
	) => {
		const leaving = ids.flatMap((id) => {
			const open = tabs.get(id)
			return open === undefined || open.profile === target ? [] : [open]
		})
		const first = leaving[0]
		const source = first?.profile
		if (first === undefined || source === undefined || target.private) return
		if (leaving.some((open) => open.profile.private)) return
		const what = leaving.length === 1 ? `“${titleOf(first)}”` : `${leaving.length} tabs`
		const pages = leaving.length === 1 ? "Its page loads" : "Their pages load"
		const going = new Set(leaving.map((open) => open.id))
		const splitLeft = leaving.some((open) => splitWith(open.id)?.tabs.some((each) => !going.has(each)))
		const placeLeft = leaving.some(
			(open) => open.name !== null || (parentOf(open.profile.pinnedTree, open.id) ?? null) !== null,
		)
		const unpinned = !placed && leaving.some((open) => placeOf(open.id)?.zone !== "Today")
		const left = [
			splitLeft &&
				(leaving.length === 1
					? " The tabs beside it in Split View stay here."
					: " The tabs beside them in Split View stay here."),
			placeLeft && " Names given in Bark and folders stay behind.",
			unpinned && " Pinned tabs and Favorites go into Today there.",
		]
			.filter((each) => each !== false)
			.join("")
		confirm(
			`Move ${what} to ${target.name}?`,
			`${pages} again with ${target.name}’s sign-ins and site data, and may ask you to sign in. Nothing of ${source.name}’s comes along.${left}`,
			() => {
				if (!profiles.includes(target)) return
				const still = leaving.filter((open) => tabs.get(open.id) === open)
				const moved = still
					.toReversed()
					.map((open) => openTab(target, urlOf(open), false, "Today").id)
					.toReversed()
				closeAll(
					still.map((open) => open.id),
					false,
				)
				if (moved.length > 0) land(moved)
			},
		)
	}

	const moveWithin = (owner: Profile, ids: ReadonlyArray<TabId>, zone: TabZone, index: number) => {
		for (const each of ids) {
			const tab = tabs.get(each)
			if (tab === undefined || zone !== "Today" || placeOf(each)?.zone === "Today") continue
			tab.lastShown = now()
			tab.unseen = false
			tab.name = null
			clearRename(each)
		}
		owner.dispatch({ _tag: "Move", ids, zone, index })
		if (owner === current()) showTabs()
		publish()
	}

	const move = (id: TabId, zone: TabZone, index: number, picks: ReadonlyArray<TabId> = [id]) => {
		const open = tabs.get(id)
		const owner = open?.profile
		if (open === undefined || owner === undefined) return
		const moving = picks.includes(id) ? picks.filter((each) => tabs.get(each)?.profile === owner) : [id]
		const cur = current()
		if (owner !== cur)
			return moveAcross(
				moving,
				cur,
				(moved) => {
					const target = tabs.get(moved[0] ?? id)?.profile
					if (target === undefined) return
					target.dispatch({ _tag: "Move", ids: moved, zone, index })
					if (target === current()) showTabs()
					publish()
				},
				true,
			)
		trackMove(owner, moving, zone, () => moveWithin(owner, moving, zone, index))
	}

	const endShared = (open: OpenTab, closeIt: (id: TabId) => void) => {
		if (!open.shared) return
		const { returnToToday } = open.shared
		moveWithin(open.profile, [open.id], "Today", 0)
		if (!returnToToday) closeIt(open.id)
	}

	const stopSharing = () => {
		for (const open of tabs.values()) endShared(open, closeAsking)
	}

	const setShareFavorites = (enabled: boolean) => {
		if (enabled === prefs().shareFavorites) return
		if (enabled)
			changeLayout({
				shareFavorites: true,
				favoriteOrder: sharedGrid(current()).map(favoriteKeyOf),
			})
		else {
			changeLayout({ shareFavorites: false })
			stopSharing()
		}
	}

	const releaseShared = (from: string) => {
		for (const open of tabs.values())
			if (open.shared?.from === from) moveWithin(open.profile, [open.id], "Today", 0)
	}

	const placeInSharedGrid = (ids: ReadonlyArray<TabId>, index: number) => {
		const moving = ids.flatMap((id) => tabs.get(id) ?? [])
		const owner = moving[0]?.profile
		if (owner === undefined) return
		const grid = sharedGrid()
		const rest = grid.filter((open) => !moving.includes(open))
		const at = grid.slice(0, Math.max(0, index)).filter((open) => !moving.includes(open)).length
		const next = rest.slice(at).find((open) => open.profile === owner)
		const place = owner.order
			.filter((row) => row.zone === "Favorite" && !ids.includes(row.id))
			.findIndex((row) => row.id === next?.id)
		moveWithin(owner, ids, "Favorite", place < 0 ? Infinity : place)
		changeLayout({ favoriteOrder: rest.toSpliced(at, 0, ...moving).map(favoriteKeyOf) })
	}

	const moveSharedFavorite = (id: TabId, index: number, picks: ReadonlyArray<TabId> = [id]) => {
		const open = tabs.get(id)
		if (!sharesFavorites() || !open || open.profile.private || open.shared) return
		const cur = current()
		if (open.profile === cur || placeOf(id)?.zone === "Favorite") {
			const own = picks.filter((each) => tabs.get(each)?.profile === open.profile)
			return placeInSharedGrid(own.includes(id) ? own : [id], index)
		}
		moveAcross(picks.includes(id) ? picks : [id], cur, (moved) => placeInSharedGrid(moved, index), true)
	}

	const openSharedFavorite = (id: TabId) => {
		const source = tabs.get(id)
		const cur = current()
		if (
			!sharesFavorites() ||
			!source ||
			source.profile.private ||
			source.profile === cur ||
			source.shared ||
			placeOf(id)?.zone !== "Favorite"
		)
			return
		const from = favoriteKeyOf(source)
		const replaced = cur.activeTabId
		const existing = cur.order.find((row) => tabs.get(row.id)?.shared?.from === from)
		if (existing) {
			select(existing.id)
			rememberPress(
				replaced === null || replaced === existing.id ? null : { id, shown: existing.id, replaced },
			)
			return
		}
		const page = source.pin ?? {
			url: urlOf(source),
			title: titleOf(source),
			favicon: source.favicon,
		}
		const match = cur.order.find((row) => {
			const open = tabs.get(row.id)
			return (
				row.zone === "Today" &&
				open &&
				urlOf(open) === page.url &&
				!grouped(row.id) &&
				!splitWith(row.id)
			)
		})
		const local =
			(match && tabs.get(match.id)) ??
			addTab(cur, "Favorite", { url: page.url, title: page.title, favicon: page.favicon }, Infinity, {
				from,
				returnToToday: false,
			})
		if (match) {
			local.shared = { from, returnToToday: true }
			moveWithin(cur, [local.id], "Favorite", Infinity)
		}
		select(local.id)
		if (replaced !== null)
			rememberPress({
				id,
				shown: local.id,
				replaced,
				undo: () => endShared(local, (each) => close(each, false)),
			})
	}

	const onDispatchOrderChanged = (
		owner: Profile,
		action: BrowserAction,
		before: ReadonlyArray<Placed>,
		after: ReadonlyArray<Placed>,
	) => {
		if (action._tag !== "Insert") {
			for (const row of before) {
				const open = row.zone === "Favorite" ? tabs.get(row.id) : undefined
				if (!open || placeOf(row.id)?.zone === "Favorite") continue
				if (open.shared) delete open.shared
				else if (open.favoriteKey) releaseShared(open.favoriteKey)
			}
		}
		if (isRestored() && !owner.private && prefs().shareFavorites) {
			const wasFavorite = new Set(before.flatMap((row) => (row.zone === "Favorite" ? [row.id] : [])))
			const saved = prefs().favoriteOrder ?? []
			const added: Array<string> = []
			for (const row of after) {
				if (row.zone !== "Favorite" || wasFavorite.has(row.id)) continue
				const open = tabs.get(row.id)
				if (!open || open.shared) continue
				if (open.favoriteKey !== undefined && saved.includes(open.favoriteKey)) continue
				added.push(favoriteKeyOf(open))
			}
			if (added.length > 0) changeLayout({ favoriteOrder: [...saved, ...added] })
		}
	}
	return {
		sharesFavorites,
		sharedGrid,
		setShareFavorites,
		moveAcross,
		moveWithin,
		move,
		stopSharing,
		releaseShared,
		moveSharedFavorite,
		openSharedFavorite,
		onDispatchOrderChanged,
	}
}
