/** Project tabs, profiles and the archive together, using the same profile and sidebar order. */
import { describe as describePinned } from "@bark/browser-state/pinned"
import type { Placed } from "@bark/browser-state/tabs"
import { type FolderId, Overlay, type Tab } from "@bark/protocol"
import { Context, Effect, Layer } from "effect"
import { ArchiveStore } from "../archive.ts"
import { live, nameOf, type OpenTab, type Profile, titleOf, urlOf } from "../browser-model.ts"
import { withProviderState } from "../mod-provider.ts"
import { atPin } from "../pinned-page.ts"
import { activeTheme, allThemes } from "../themes.ts"
import { AgentControl } from "./AgentControl.ts"
import { BrowserPrefs } from "./BrowserPrefs.ts"
import { ExtensionsAndMods } from "./ExtensionsAndMods.ts"
import { PageLifecycle } from "./PageLifecycle.ts"
import { ProfileRegistry } from "./ProfileRegistry.ts"
import { TabStore } from "./TabStore.ts"
import { WindowChrome } from "./WindowChrome.ts"

const showsArchive = Overlay.isAnyOf(["Archive", "Palette"])

export class WorkspaceProjection extends Context.Service<WorkspaceProjection>()(
	"bark/browser/WorkspaceProjection",
	{
		make: Effect.gen(function* () {
			const { prefs } = yield* BrowserPrefs
			const { iconUrl, extensionIcon, extensionFace, overlays, snapshots } = yield* WindowChrome
			const { profiles, current, themeStore, browserSync } = yield* ProfileRegistry
			const tabStore = yield* TabStore
			const {
				tabs,
				groups,
				pinnedFolders,
				floatingSidebar,
				splitView,
				shownOrder,
				sharedGrid,
				canGoBack,
				settleFolderPreview,
			} = tabStore
			const { certificateErrorOf, tintOf, enginePromptState, trialState } = yield* PageLifecycle
			const { sendPageMenus } = yield* ExtensionsAndMods
			const agent = yield* AgentControl
			const archiveStore = yield* ArchiveStore

			const tabOf = ({ id, zone }: Placed, open: OpenTab, folder: FolderId | null): Tab => {
				const contents = live(open)
				const overlay = overlays.current()
				// Only the carried tab needs its saved image. Never capture or wake a page for a drag.
				const carried =
					overlay?._tag === "SplitDrop" &&
					overlay.tab === id &&
					!open.profile.private &&
					open.profile === current()
				return {
					id,
					url: urlOf(open),
					title: titleOf(open),
					zone,
					...(open.favoriteKey && { favoriteKey: open.favoriteKey }),
					...(open.shared && { sharedFrom: open.shared.from }),
					folder,
					favicon: iconUrl(open.favicon, open.profile.session),
					tint: zone === "Favorite" ? tintOf(open) : null,
					color: open.color,
					loading: contents?.isLoading() ?? false,
					canGoBack: canGoBack(open),
					canGoForward:
						contents?.canGoForward() ??
						(open.history !== null && open.history.index < open.history.entries.length - 1),
					audible: contents?.isAudible() ?? false,
					muted: contents?.isMuted() ?? false,
					problem: open.problem,
					waking: open.waking !== null,
					asleep: contents === undefined,
					snapshot:
						open.waking?.snapshot ??
						(carried ? snapshots.url(open.profile.dir, urlOf(open)) : null),
					certificateError: certificateErrorOf(urlOf(open)),
					name: nameOf(open, zone),
					pin:
						zone === "Today" || open.pin === null
							? null
							: {
									url: open.pin.url,
									title: open.pin.title,
									favicon: iconUrl(open.pin.favicon, open.profile.session),
								},
					away: zone !== "Today" && !atPin(open.pin, urlOf(open)),
					lastShown: open.unseen ? 0 : open.lastShown,
				}
			}

			const tabsOf = (owner: Profile, pinned: ReturnType<typeof describePinned> | "Favorites") => {
				const favoritesOnly = pinned === "Favorites"
				const folderOf = favoritesOnly ? undefined : pinned.folderOf
				return shownOrder(owner).flatMap((placed) => {
					if (favoritesOnly && placed.zone !== "Favorite") return []
					const open = tabs.get(placed.id)
					return open === undefined ? [] : [tabOf(placed, open, folderOf?.get(placed.id) ?? null)]
				})
			}

			const archiveShown = () => {
				const cur = current()
				const { after, littleAfter, tabs: archived } = archiveStore.of(cur.id)
				const shown = overlays.current()
				const showing = shown !== null && showsArchive(shown)
				return {
					after,
					littleAfter,
					tabs: showing
						? archived.map((tab) => ({ ...tab, favicon: iconUrl(tab.favicon, cur.session) }))
						: [],
				}
			}

			const state = () => {
				const cur = current()
				const activeIndex = profiles.indexOf(cur)
				const { shareFavorites } = prefs()
				// The folder list and each tab's parent come from the same walk of its profile.
				const pinned = profiles.map((each) => describePinned(each.pinnedTree, each.id))
				const pinsOf = (owner: Profile, index: number) =>
					pinned[index] ?? describePinned(owner.pinnedTree, owner.id)
				return {
					...trialState(),
					...(overlays.current()?._tag === "Settings" && {
						websiteStorage: {
							locations: cur.session.websiteStorage.inventory(),
							mirrorBytes: cur.session.websiteStorage.usage(),
							budget: cur.session.websiteStorage.budget.profileBytes,
						},
					}),
					sync: browserSync.status(),
					profiles: profiles.map((each, index) => ({
						id: each.id,
						name: each.name,
						themeId: each.themeId,
						icon: each.icon,
						tabs:
							each !== cur &&
							(Math.abs(index - activeIndex) <= 1 || each === tabStore.draggedFrom())
								? tabsOf(each, pinsOf(each, index))
								: each !== cur && shareFavorites && !each.private
									? tabsOf(each, "Favorites")
									: [],
						activeTabId: each.activeTabId,
						private: each.private,
						pinnedCollapsed: each.pinnedCollapsed,
					})),
					activeProfileId: cur.id,
					mods: withProviderState(cur.mods.views(), cur.session.extensions, cur.extensionInstall),
					tabs: tabsOf(cur, pinsOf(cur, activeIndex)),
					activeTabId: cur.activeTabId,
					openedBehind: tabStore.openedBehind()?.id ?? null,
					sidebarFloating: floatingSidebar.floating(),
					...enginePromptState(),
					extensions: cur.session.extensions
						.list()
						.map(({ id, name, version, runtimes, shortcut }) => {
							const badge = cur.session.extensions.badge?.(id)
							const icon = extensionIcon(cur.session.extensions, id, version)
							const face = extensionFace(cur.session.extensions, id)
							return {
								id,
								name,
								version,
								pinned: cur.pinned.has(id),
								...(runtimes && { runtimes }),
								...(badge !== undefined && { badge }),
								...(icon !== undefined && { icon }),
								...(face !== undefined && { face }),
								...(shortcut !== undefined && { shortcut }),
							}
						}),
					extensionInstall: cur.extensionInstall,
					themes: allThemes(themeStore.current()),
					themeId: activeTheme(themeStore.current()).id,
					groups: groups.shown(),
					liveFolders: profiles.flatMap((each) =>
						each.liveFolders.map((folder) => ({ ...folder, profile: each.id })),
					),
					archive: archiveShown(),
					closedTabs: cur.closed.length,
					canUndoSidebar: tabStore.canUndoSidebar(),
					folders: pinned.flatMap((each) => each.folders),
					renamingFolder: pinnedFolders.renaming(),
					renamingTab: tabStore.renamingTab(),
					splits: profiles.flatMap((each) => each.splits),
					agent: agent.current(),
					...(shareFavorites && {
						sharedFavoriteOrder: sharedGrid().map((open) => open.id),
					}),
				}
			}
			return {
				state,
				privateTabIds: () =>
					new Set([...tabs.values()].flatMap((open) => (open.profile.private ? [open.id] : []))),
				prepare: () => {
					sendPageMenus()
					settleFolderPreview()
					splitView.tellLinks()
				},
			}
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make)
}
