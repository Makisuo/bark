/**
 * Chrome extensions, Bark mods, Boosts, and live folders: owns `makeBoostPages`, `makeLiveFolderSync`,
 * extension pinning/install/approval/activation, and mod page context menus.
 */
import type { ExtensionAction, ExtensionInstallFailed, ExtensionInstallRequest, PageMenu } from "@bark/engine"
import { Desktop } from "@bark/engine/desktop"
import { installWarnings } from "@bark/engine/extension-manifest"
import { boostFor, ExtensionInstall, modCommand, Overlay } from "@bark/protocol"
import { Context, Effect, Layer, Option, Predicate } from "effect"
import { makeBoostPages } from "../boost-pages.ts"
import { pageMods } from "../boosts.ts"
import { pinnedExtensionsFile, type Profile, urlOf } from "../browser-model.ts"
import { clickExtensionButton } from "../extension-button.ts"
import { extensionMenu } from "../extension-menu.ts"
import { makeLiveFolderSync } from "../live-folder-sync.ts"
import { providerTarget } from "../mod-provider.ts"
import { savedPinnedExtensions } from "../saved.ts"
import { BrowserRuntime } from "./BrowserRuntime.ts"
import type { FeatureCommands } from "./commands.ts"
import { extensionKeysOver } from "./overlay.ts"
import { PageLifecycle } from "./PageLifecycle.ts"
import { ProfileRegistry } from "./ProfileRegistry.ts"
import { SecondaryWindows } from "./SecondaryWindows.ts"
import { TabStore } from "./TabStore.ts"
import { WindowChrome } from "./WindowChrome.ts"

const MOD_MENU = "Bark mods"
const STORE_PAGE = "https://chromewebstore.google.com/detail/"

export class ExtensionsAndMods extends Context.Service<ExtensionsAndMods>()(
	"bark/browser/ExtensionsAndMods",
	{
		make: Effect.gen(function* () {
			const runtime = yield* BrowserRuntime
			const chrome = yield* WindowChrome
			const profileRegistry = yield* ProfileRegistry
			const tabStore = yield* TabStore
			const pageLifecycle = yield* PageLifecycle
			const secondaryWindows = yield* SecondaryWindows
			const desktop = yield* Desktop

			const { runFork, write, tearingDown, publish } = runtime
			const { window, ui, overlays, menus, notify } = chrome
			const { profiles, current, profileOf } = profileRegistry
			const { tabs, active, ownerOf, select, openTab } = tabStore
			const { popOutMod } = secondaryWindows

			const boostPages = yield* makeBoostPages({
				tabs,
				active,
				ownerOf,
				write,
				publish,
				closeOverlay: overlays.close,
			})

			const liveFolderSync = yield* makeLiveFolderSync({
				window,
				profiles,
				tabs,
				currentProfile: current,
				write,
				publish,
				select,
				openTab,
				showMenu: menus.show,
				tearingDown,
			})

			const modMenuOf = (owner: Profile): PageMenu => ({
				label: MOD_MENU,
				items: owner.mods.views().flatMap((mod) => {
					const { id, name, ui: modUi } = mod.manifest
					return (modUi?.commands ?? []).flatMap((entry) =>
						entry.contextMenu === undefined || !modCommand(mod, entry.id)
							? []
							: [
									{
										label: name + " · " + entry.title,
										context: entry.contextMenu,
										run: () => {
											const next = owner.mods.find(id)
											if (next?.instance === mod.instance && modCommand(next, entry.id))
												popOutMod(owner, id, entry.id, entry.height)
										},
									},
								],
					)
				}),
			})

			const pageMenusSent = new WeakMap<Profile, string>()
			const sendPageMenus = () => {
				for (const owner of profiles) {
					const setPageMenu = Option.getOrUndefined(owner.session.setPageMenu)
					if (setPageMenu === undefined) continue
					const menu = modMenuOf(owner)
					const key = JSON.stringify([
						owner.mods.views().map((mod) => mod.instance),
						menu.items.map(({ label, context }) => [label, context]),
					])
					if (pageMenusSent.get(owner) === key) continue
					pageMenusSent.set(owner, key)
					setPageMenu(menu)
				}
			}

			const activateExtension = (action: ExtensionAction) =>
				current().session.extensions.activate(ui.page, action)

			/** Clicks the extension's button, and says so when nothing came of it. */
			const activateOrSay = (action: ExtensionAction) =>
				activateExtension(action).pipe(
					Effect.catch((error) =>
						Effect.logWarning("Extension activation failed", error).pipe(
							Effect.andThen(
								notify(
									"The extension did not open",
									typeof error.cause === "string" ? error.cause : "Its button did nothing.",
								),
							),
						),
					),
				)

			/** Clicks the extension's button for its keys, wherever the button is, unless an overlay is to stay. */
			const openExtension = (id: string) => {
				const over = extensionKeysOver(overlays.current())
				if (over === "Nothing") return
				if (over === "Close") overlays.close()
				void runFork(clickExtensionButton({ window, activateExtension: activateOrSay }, id))
			}

			const approveExtensionInstall = ({ name, manifest, added }: ExtensionInstallRequest) => {
				const warnings = added ?? installWarnings(manifest)
				const lines = warnings.map((line) => `• ${line}`).join("\n")
				return desktop
					.ask(window, {
						kind: "Question",
						message: added ? `Update “${name}”?` : `Add “${name}”?`,
						detail: added
							? `The new version could also:\n${lines}`
							: warnings.length === 0
								? ""
								: `It can:\n${lines}`,
						buttons: added ? ["Update", "Not Now"] : ["Add Extension", "Cancel"],
						defaultButton: 0,
						cancelButton: 1,
					})
					.pipe(Effect.map((response) => response === 0))
			}

			const setExtensionPinned = (id: string, pin: boolean) => {
				const cur = current()
				const { pinned } = cur
				cur.pinned = new Set(pin ? [...pinned, id] : [...pinned].filter((each) => each !== id))
				if (!cur.private) write(pinnedExtensionsFile(cur), savedPinnedExtensions.write(cur.pinned))
				publish()
			}

			const toggleExtensionPinned = (id: string) => setExtensionPinned(id, !current().pinned.has(id))

			/** Asks before the extension goes, with what it kept. */
			const confirmExtensionRemoval = (owner: Profile, id: string, name: string) =>
				desktop
					.ask(window, {
						kind: "Question",
						message: `Remove “${name}”?`,
						detail: "Its settings and what it saved in this profile go with it.",
						buttons: ["Remove", "Cancel"],
						defaultButton: 0,
						cancelButton: 1,
					})
					.pipe(
						Effect.map((response) => {
							if (response === 0 && profiles.includes(owner))
								owner.session.extensions.uninstall(id)
						}),
					)

			/** The menu of the extension's button, under it. */
			const showExtensionMenu = ({ id, anchor }: ExtensionAction) => {
				const owner = current()
				const { extensions } = owner.session
				const found = extensions.list().find((each) => each.id === id)
				if (found === undefined) return
				const open = (url: string) => void openTab(owner, url, true, "Today")
				menus.show(
					found.name,
					extensionMenu(
						{
							name: found.name,
							pinned: owner.pinned.has(id),
							options: extensions.optionsPage(id),
							removable: !owner.private,
						},
						{
							openStorePage: () => open(`${STORE_PAGE}${id}`),
							openOptions: open,
							togglePinned: () => toggleExtensionPinned(id),
							manage: () =>
								overlays.open(Overlay.cases.Settings.make({ section: "Extensions" })),
							remove: () => void runFork(confirmExtensionRemoval(owner, id, found.name)),
						},
					),
					Math.round(anchor.x),
					Math.round(anchor.y + anchor.height),
				)
			}

			/** What went wrong installing an extension, in words. */
			const installFailure = ({ cause }: ExtensionInstallFailed) =>
				cause instanceof Error ? cause.message : String(cause)

			const installExtensionFromSettings = (id: string) => {
				const owner = current()
				if (
					Predicate.isTagged(owner.extensionInstall, "Installing") ||
					owner.session.extensions.has(id)
				)
					return
				owner.extensionInstall = ExtensionInstall.cases.Installing.make({ id })
				publish()
				void runFork(
					owner.session.extensions.install(id, { ask: true }).pipe(
						Effect.match({
							onSuccess: (): ExtensionInstall | null => null,
							onFailure: (error): ExtensionInstall | null =>
								ExtensionInstall.cases.Failed.make({ id, message: installFailure(error) }),
						}),
						Effect.map((next) => {
							owner.extensionInstall = next
							if (!tearingDown()) publish()
						}),
					),
				)
			}

			/**
			 * The extensions each profile's Web Store button is installing, until Bark has asked and told any
			 * failure: another click meanwhile does nothing.
			 */
			const installingFromStore = new WeakMap<Profile, Set<string>>()

			/**
			 * Installs what the Web Store's button asked for in a page of `owner`'s, asking first as Settings does.
			 * Settings' own install state is left alone: a failure is told at once, as the store page that asked
			 * has nothing of Bark's to show it.
			 */
			const installExtensionFromStore = (owner: Profile, id: string) => {
				const installing = installingFromStore.get(owner) ?? new Set<string>()
				if (installing.has(id) || owner.session.extensions.has(id)) return
				installingFromStore.set(owner, installing.add(id))
				void runFork(
					owner.session.extensions.install(id, { ask: true }).pipe(
						Effect.asVoid,
						Effect.catch((error) =>
							// A profile closed meanwhile, or the browser quitting, has nobody to tell.
							tearingDown() || !profiles.includes(owner)
								? Effect.void
								: Effect.asVoid(notify("Could not add the extension", installFailure(error))),
						),
						Effect.ensuring(Effect.sync(() => installing.delete(id))),
					),
				)
			}

			const commands = {
				CreateBoost: boostPages.createBoost,
				ChangeBoost: ({ id, change }) => boostPages.changeBoost(id, change, current()),
				DeleteBoost: ({ id }) => boostPages.deleteBoost(id, current()),
				ZapElements: () => void runFork(boostPages.zapElements),
				ActivateExtension: (action) => {
					const cur = current()
					if (action.profile !== cur.id || !cur.session.extensions.has(action.id)) return
					overlays.closeIfShowing("SiteControls")
					if (action.menu) return showExtensionMenu(action)
					void runFork(activateOrSay(action))
				},
				ToggleExtensionPinned: ({ id }) => toggleExtensionPinned(id),
				InstallExtension: ({ id }) => installExtensionFromSettings(id),
				UninstallExtension: ({ id }) => current().session.extensions.uninstall(id),
				SaveMod: ({ profile: id, manifest }) => {
					const cur = current()
					if (cur.id === id && !cur.private) cur.mods.save(manifest)
				},
				OpenModCommand: ({ profile: owner, id, command, detach }) => {
					const target = profileOf(owner)
					const entry = modCommand(target?.mods.find(id), command)
					if (!target || target.private || !entry) return
					const cur = current()
					if (detach) {
						const shown = overlays.current()
						if (
							target === cur &&
							Overlay.guards.Palette(shown) &&
							shown.mod?.id === id &&
							shown.mod.command === command
						)
							overlays.close()
						popOutMod(target, id, command, entry.height)
					} else if (target === cur) {
						const shown = overlays.current()
						const mode = Overlay.guards.Palette(shown) ? shown.mode : "NewTab"
						if (mode !== "Split")
							overlays.open(Overlay.cases.Palette.make({ mode, mod: { id, command } }))
					}
				},
				BackModCommand: () => {
					const shown = overlays.current()
					if (Overlay.guards.Palette(shown) && shown.mod)
						overlays.open(Overlay.cases.Palette.make({ mode: shown.mode }))
				},
				SetModState: ({ profile: owner, id, instance, value }) =>
					profileOf(owner)?.mods.share(id, instance, value),
				SetModSurface: ({ profile: owner, id, surface, visible }) => {
					const cur = current()
					if (cur.id === owner && !cur.private) cur.mods.show(id, surface, visible)
				},
				SetModEnabled: ({ profile: owner, id, enabled }) => {
					const cur = current()
					if (cur.id === owner && !cur.private) cur.mods.enable(id, enabled)
				},
				RemoveMod: ({ profile: owner, id }) => {
					const cur = current()
					if (cur.id === owner && !cur.private) cur.mods.remove(id)
				},
				UseModProvider: (request) => {
					const cur = current()
					const target = providerTarget(
						request,
						cur.id,
						cur.private,
						cur.mods.find(request.id),
						cur.session.extensions,
					)
					if (!target) return
					if (request.action === "Install") return installExtensionFromSettings(target.id)
					if (overlays.current() !== null) overlays.close()
					for (const tab of tabs.values()) {
						if (tab.profile === cur && urlOf(tab).split("?")[0] === target.setupPage)
							return select(tab.id)
					}
					if (!active()) openTab(cur, target.helpUrl, true, "Today")
					void runFork(
						clickExtensionButton({ window, activateExtension }, target.id).pipe(
							Effect.catch(() =>
								notify(
									"Could not open the extension",
									"Try opening it from the Extensions menu.",
								),
							),
						),
					)
				},
				RefreshMod: ({ profile: owner, id }) => {
					const cur = current()
					if (cur.id === owner && !cur.private) cur.mods.refresh(id)
				},
				OpenModLink: ({ profile: owner, id, url }) => {
					const cur = current()
					const mod = cur.mods.find(id)
					if (cur.id === owner && mod?.enabled && mod.rows.some((row) => row.url === url))
						openTab(cur, url, true, "Today")
				},
				ToggleLiveFolderCollapsed: ({ id }) =>
					liveFolderSync.changeLiveFolder(id, (folder) => ({
						...folder,
						collapsed: !folder.collapsed,
					})),
				OpenLiveFolderItem: ({ id, url }) => liveFolderSync.openLiveFolderItem(id, url),
				ConnectLiveFolder: () => void runFork(liveFolderSync.connectLiveFolders),
				ShowLiveFolderMenu: ({ id, x, y }) => liveFolderSync.liveFolderMenu(id, x, y),
			} satisfies FeatureCommands

			// Register hooks into PageLifecycle and ProfileRegistry.
			pageLifecycle.registerHooks({
				boostFrame: boostPages.boostFrame,
				hasPageModsOrBoost: (owner, url) =>
					boostFor(owner.boosts, url) !== undefined || pageMods(owner.mods.views(), url).length > 0,
				modMenuOf,
			})

			profileRegistry.registerHooks({
				onModsContentChanged: boostPages.updatePages,
				approveExtensionInstall,
				installExtensionFromStore,
			})

			return {
				boostPages,
				liveFolderSync,
				sendPageMenus,
				activateExtension,
				openExtension,
				setExtensionPinned,
				commands,
				newPullRequestsFolder: () => liveFolderSync.addLiveFolder(current(), "GitHubPullRequests"),
			}
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make)
}
