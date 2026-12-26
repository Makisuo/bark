import {
	DEFAULT_THEME_ID,
	type FolderId,
	mapLook,
	PRESET_THEMES,
	type ProfileId,
	type TabId,
	type Theme,
	type ThemeId,
	versionsOf,
} from "@bark/protocol"
import { Match, Predicate } from "effect"
import { randomUUID } from "node:crypto"
import { type OpenTab, type Profile, urlOf } from "../browser-model.ts"
import { MAIN_WINDOW } from "@bark/browser-state"
import type { LayoutPrefs } from "@bark/browser-state/layout-prefs"
import { folderNode, type PinnedNode, type PinnedTree, tabNode } from "@bark/browser-state/pinned"
import type { ProfileMeta } from "../profiles.ts"
import { type Mutation, Item, portableUrl, validate } from "./items.ts"

/** The address a Pinned tab syncs as: its pinned page, not wherever it has wandered since. */
const pinnedUrlOf = (tab: OpenTab) => tab.pin?.url ?? urlOf(tab)

/**
 * A theme as it syncs, without its texture and shader. A Bark from before textures drops what it does not
 * know of an item, sees that the item is not what was signed, and stops syncing altogether.
 */
const sharedTheme = (theme: Theme): Theme => ({
	...theme,
	look: mapLook(theme.look, ({ texture: _, shader: __, ...plain }) => plain),
})

/** A synced theme in the texture and shader this device has for it, which its item does not say. */
export const withLocalTexture = (synced: Theme, local: Theme | undefined): Theme => {
	const own = local ? versionsOf(local.look) : []
	if (versionsOf(synced.look).some((each) => each.texture !== undefined)) return synced
	const look = mapLook(synced.look, (backdrop) => {
		const { texture, shader } = own.find((each) => each.scheme === backdrop.scheme) ?? own[0] ?? {}
		return {
			...backdrop,
			...(texture !== undefined && { texture }),
			...(shader !== undefined && { shader }),
		}
	})
	return { ...synced, look }
}

export interface Model {
	readonly profiles: ReadonlyArray<Profile>
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	readonly themes: ReadonlyArray<Theme>
	readonly prefs: LayoutPrefs
}

export const snapshot = ({ profiles, tabs, themes, prefs }: Model) => {
	const items: Array<Item> = [
		{ _tag: "AddressBar", place: prefs.addressBar },
		{ _tag: "ConfirmQuit", confirm: prefs.confirmQuit },
	]
	for (const theme of themes) items.push({ _tag: "Theme", theme: sharedTheme(theme) })
	for (const owner of profiles) {
		if (owner.private) continue
		const { id: profile, name, icon, themeId } = owner
		items.push({ _tag: "Profile", id: profile, name, icon }, { _tag: "Appearance", id: profile, themeId })
		const walk = (tree: PinnedTree, parent: FolderId | null) => {
			let at = 0
			for (const node of tree)
				Match.valueTags(node, {
					Folder: (node) => {
						items.push(
							{
								_tag: "Folder",
								profile,
								id: node.id,
								name: node.name,
								collapsed: node.collapsed,
							},
							{ _tag: "Position", profile, id: node.id, parent, at: at++ },
						)
						walk(node.children, node.id)
					},
					Tab: (node) => {
						const tab = tabs.get(node.id)
						if (!tab || tab.profile !== owner) throw new Error("Unsettled sidebar")
						const url = pinnedUrlOf(tab)
						if (!portableUrl(url)) {
							delete tab.syncId
							return
						}
						const id = (tab.syncId ??= randomUUID())
						items.push(
							{ _tag: "Pin", profile, id, url, name: tab.name },
							{ _tag: "Position", profile, id, parent, at: at++ },
						)
					},
				})
		}
		walk(owner.pinnedTree, null)
	}
	return validate(items)
}

type Node = Extract<Item, { _tag: "Folder" | "Pin" }>
type Position = Extract<Item, { _tag: "Position" }>
interface Sidebar {
	readonly nodes: Map<string, Node>
	readonly positions: Map<string, Position>
}

/** Concurrent moves can form a cycle or orphan a child. Promote such nodes to the root, deterministically. */
const childrenOf = ({ nodes, positions }: Sidebar) => {
	const groups = new Map<string | null, Array<Node>>()
	const parentOf = (id: string) => positions.get(id)?.parent ?? null
	for (const node of nodes.values()) {
		let parent = parentOf(node.id)
		const seen = new Set([node.id])
		for (let next = parent; next !== null; next = parentOf(next)) {
			if (seen.has(next) || !Predicate.isTagged(nodes.get(next), "Folder") || seen.size > 100) {
				parent = null
				break
			}
			seen.add(next)
		}
		const group = groups.get(parent) ?? []
		group.push(node)
		groups.set(parent, group)
	}
	const rank = (node: Node) => positions.get(node.id)?.at ?? Infinity
	for (const group of groups.values()) group.sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : 1))
	return groups
}

interface SyncedPrefs {
	addressBar?: LayoutPrefs["addressBar"]
	confirmQuit?: boolean
}

export const materialize = (changes: ReadonlyArray<Mutation>) => {
	const profiles: Array<typeof Item.cases.Profile.Type> = []
	const themes: Array<Theme> = []
	const appearance = new Map<ProfileId, ThemeId>()
	const sidebars = new Map<ProfileId, Sidebar>()
	const prefs: SyncedPrefs = {}
	const folderIds = new Set<string>()
	const sidebarOf = (profile: ProfileId) => {
		let sidebar = sidebars.get(profile)
		if (!sidebar) {
			sidebar = { nodes: new Map(), positions: new Map() }
			sidebars.set(profile, sidebar)
		}
		return sidebar
	}
	const addNode = (node: Node) => {
		const { nodes } = sidebarOf(node.profile)
		if (nodes.has(node.id)) throw new Error("Duplicate node")
		nodes.set(node.id, node)
	}
	const apply = Item.match({
		Profile: (profile) => profiles.push(profile),
		Appearance: ({ id, themeId }) => appearance.set(id, themeId),
		Theme: ({ theme }) => themes.push(theme),
		AddressBar: ({ place }) => {
			prefs.addressBar = place
		},
		ConfirmQuit: ({ confirm }) => {
			prefs.confirmQuit = confirm
		},
		Position: (position) => sidebarOf(position.profile).positions.set(position.id, position),
		Pin: addNode,
		Folder: (folder) => {
			if (folderIds.has(folder.id)) throw new Error("Duplicate folder")
			folderIds.add(folder.id)
			addNode(folder)
		},
	})
	for (const { value } of changes) if (value) apply(value)
	const available = new Set([...PRESET_THEMES, ...themes].map((theme) => theme.id))
	const metas = profiles.map(({ id, name, icon }): ProfileMeta => {
		const themeId = appearance.get(id) ?? DEFAULT_THEME_ID
		return { id, name, icon, themeId: available.has(themeId) ? themeId : DEFAULT_THEME_ID }
	})
	return { metas, themes, sidebars, prefs }
}

/**
 * Reuse local tabs (including their histories, renderers and splits). When a pin disappears or its
 * destination changes, keep the old page in Today. Never navigate an existing page on another device's behalf.
 */
export const applySidebar = (
	owner: Profile,
	tabs: Model["tabs"],
	sidebar: Sidebar | undefined,
	add: (url: string) => OpenTab,
) => {
	const groups = sidebar ? childrenOf(sidebar) : new Map<string | null, Array<Node>>()
	const existing = new Map<string, OpenTab>()
	const local = new Map<string | null, Array<{ at: number; node: PinnedNode }>>()
	const collect = (tree: PinnedTree, parent: string | null) => {
		for (const [at, node] of tree.entries())
			Match.valueTags(node, {
				Folder: ({ children, id }) => collect(children, id),
				Tab: (node) => {
					const tab = tabs.get(node.id)
					if (!tab) return
					if (tab.syncId && portableUrl(pinnedUrlOf(tab))) existing.set(tab.syncId, tab)
					else {
						const target =
							parent && Predicate.isTagged(sidebar?.nodes.get(parent), "Folder") ? parent : null
						const list = local.get(target) ?? []
						list.push({ at, node })
						local.set(target, list)
					}
				},
			})
	}
	collect(owner.pinnedTree, null)
	const build = (parent: string | null): Array<PinnedNode> => {
		const tree = (groups.get(parent) ?? []).map((node): PinnedNode =>
			Match.valueTags(node, {
				Folder: ({ id, name, collapsed }) => folderNode(id, name, build(id), collapsed),
				Pin: (node) => {
					const old = existing.get(node.id)
					const tab = old && pinnedUrlOf(old) === node.url ? old : add(node.url)
					if (tab === old) existing.delete(node.id)
					tab.syncId = node.id
					tab.name = node.name
					return tabNode(tab.id)
				},
			}),
		)
		for (const { at, node } of local.get(parent) ?? []) tree.splice(at, 0, node)
		return tree
	}
	const tree = build(null)
	const removed = new Set<TabId>()
	for (const tab of existing.values()) {
		delete tab.syncId
		removed.add(tab.id)
	}
	owner.dispatch({ _tag: "SyncPins", window: MAIN_WINDOW, tree, removed })
}
