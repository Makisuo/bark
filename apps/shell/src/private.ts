/**
 * The Private profile (⇧⌘N), Bark's private window: a profile in the one window like any other while it is
 * open, whose session lives in memory and none of whose things are written. It is never in
 * `profiles.json`, agents do not see into it, and closing it or quitting lets go of all it held. These are
 * its rules, pure so they are tested without Electron; the browser keeps to them where it writes.
 */
import {
	type BrowserState,
	type DownloadId,
	PRIVATE_THEME_ID,
	ProfileIcon,
	ProfileId,
	type TabId,
} from "@bark/protocol"
import { type ProfileMeta } from "./profiles.ts"

const PRIVATE_PROFILE_NAME = "Private"

/** A new Private profile's id, from a random `suffix`; no saved profile's id starts so. */
export const privateProfileId = (suffix: string) => ProfileId.make(`private-${suffix}`)

export const privateProfileMeta = (id: ProfileId): ProfileMeta => ({
	id,
	name: PRIVATE_PROFILE_NAME,
	themeId: PRIVATE_THEME_ID,
	// The sidebar draws the Private profile's own icon whatever this is (`Profile.private`).
	icon: ProfileIcon.cases.Glyph.make({ name: "moon" }),
})

/**
 * Its session's partition. Without `persist:` Chromium keeps the session's cookies, storage and cache in
 * memory alone, and a new id is a new, empty session.
 */
export const privatePartition = (id: ProfileId) => `bark-${id}`

/** What `profiles.json` holds: the profiles but the Private one, and the active one unless it is Private. */
export const savedProfilesOf = (
	profiles: ReadonlyArray<ProfileMeta & { readonly private: boolean }>,
	/** The profile on screen, and the one before it that was not Private, for when it is. */
	active: ProfileId,
	lastPublic: ProfileId,
): { readonly profiles: ReadonlyArray<ProfileMeta>; readonly active: ProfileId } => {
	const kept = profiles.filter((each) => !each.private)
	const shown = kept.find((each) => each.id === active) ?? kept.find((each) => each.id === lastPublic)
	return {
		profiles: kept.map(({ id, name, themeId, icon }) => ({ id, name, themeId, icon })),
		active: shown?.id ?? kept[0]?.id ?? active,
	}
}

/** What of the Private profile agents must not see: its tabs and its downloads. */
export interface PrivateParts {
	readonly tabs: ReadonlySet<TabId>
	readonly downloads: ReadonlySet<DownloadId>
}

/**
 * The browser's state as agents see it (`control/Control.ts`): the Private profile is there by name alone,
 * with no tabs, and while it is on screen there is no active tab, site or page over it to read. Its
 * groups, splits, folders, players, Little Arcs and downloads are left out.
 */
export const agentView = (state: BrowserState, hidden: PrivateParts): BrowserState => {
	const privateIds = new Set(state.profiles.flatMap((each) => (each.private ? [each.id] : [])))
	if (privateIds.size === 0 && hidden.downloads.size === 0) return state
	const visible = (tabs: ReadonlyArray<TabId>) => !tabs.some((tab) => hidden.tabs.has(tab))
	const general: BrowserState = {
		...state,
		profiles: state.profiles.map((each) =>
			each.private ? { ...each, tabs: [], activeTabId: null } : each,
		),
		downloads: state.downloads.filter((each) => !hidden.downloads.has(each.id)),
		groups: state.groups.filter((group) => visible(group.tabs)),
		splits: state.splits.filter((split) => visible(split.tabs)),
		liveFolders: state.liveFolders.filter((folder) => !privateIds.has(folder.profile)),
		folders: state.folders.filter((folder) => !privateIds.has(folder.profile)),
		nowPlaying: state.nowPlaying.filter((each) => !hidden.tabs.has(each.tabId)),
		littleArcs: state.littleArcs.filter((little) => !privateIds.has(little.profile)),
	}
	if (!privateIds.has(state.activeProfileId)) return general
	return {
		...general,
		tabs: [],
		activeTabId: null,
		extensions: [],
		overlay: null,
		site: null,
		prompt: null,
		signIn: null,
		partition: "",
		archive: { ...state.archive, tabs: [] },
		closedTabs: 0,
		peek: null,
		sidePanel: null,
		menu: null,
		toast: null,
	}
}
