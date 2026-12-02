/**
 * The sidebar's order of tabs: one list, grouped by zone, Favorites first, then Pinned, then Today. These
 * are pure so the shell's bookkeeping can be tested without Electron.
 */
import type { TabId, TabZone } from "@bark/protocol"

export interface Placed {
	readonly id: TabId
	readonly zone: TabZone
}

const RANK = { Favorite: 0, Pinned: 1, Today: 2 } satisfies Record<TabZone, number>

/** Orders tabs as the sidebar shows them, keeping their order within each zone. */
export const sidebarOrder = <T extends Placed>(tabs: ReadonlyArray<T>): Array<T> =>
	tabs
		.map((tab, position) => ({ tab, position }))
		.toSorted((a, b) => RANK[a.tab.zone] - RANK[b.tab.zone] || a.position - b.position)
		.map(({ tab }) => tab)

/**
 * Moves `id` into `zone`, before the tab now at `index` among that zone's other tabs, or to the zone's end
 * when `index` is past it. An unknown id leaves the order as it is.
 */
export const moveTab = <T extends Placed>(
	tabs: ReadonlyArray<T>,
	id: TabId,
	zone: TabZone,
	index: number,
	withZone: (tab: T, zone: TabZone) => T,
): Array<T> => {
	const moving = tabs.find((tab) => tab.id === id)
	if (moving === undefined) return sidebarOrder(tabs)
	const rest = sidebarOrder(tabs.filter((tab) => tab.id !== id))
	const inZone = rest.filter((tab) => tab.zone === zone)
	const before = inZone[Math.max(0, index)]
	const moved = withZone(moving, zone)
	if (before !== undefined) {
		const at = rest.indexOf(before)
		return [...rest.slice(0, at), moved, ...rest.slice(at)]
	}
	const last = inZone.at(-1)
	if (last !== undefined) {
		const at = rest.indexOf(last) + 1
		return [...rest.slice(0, at), moved, ...rest.slice(at)]
	}
	const after = rest.findIndex((tab) => RANK[tab.zone] > RANK[zone])
	return after === -1 ? [...rest, moved] : [...rest.slice(0, after), moved, ...rest.slice(after)]
}
