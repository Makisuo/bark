/**
 * Profile registry, themes, session creation, persistence and lifecycle: owns the ordered list of
 * `Profile`s, the active profile and last public profile, `themeStore`, `makeProfile`/`startProfile`,
 * `profileLifecycle`, per-profile site-engine persistence, and HTTP cache clearing.
 */
import { MAIN_WINDOW, makeBrowserStore, selectedIn, type BrowserAction } from "@bark/browser-state"
import type { Placed } from "@bark/browser-state/tabs"
import {
	type DeviceRequest,
	type DisplayRequest,
	type Download,
	type EngineName,
	type ExtensionInstallRequest,
	type ExtensionPopup,
	type Page,
	type PermissionRequest,
	type Session,
	type SessionHandlers,
	type SidePanelRequest,
	type SignInRequest,
} from "@bark/engine"
import { Desktop } from "@bark/engine/desktop"
import {
	type Boost,
	type Credentials,
	DEFAULT_PROFILE_ID,
	Overlay,
	type ProfileId,
	type SitePermission,
	type TabId,
} from "@bark/protocol"
import { Context, Effect, Layer, Option, Scope, Stream } from "effect"
import { join } from "node:path"
import { Arc } from "../arc-import.ts"
import { ArchiveStore } from "../archive.ts"
import { savedBoosts } from "../boosts.ts"
import {
	extensionsPathOf,
	pinnedExtensionsFile,
	privateExtensionsRoot,
	type Profile,
	type SavedProfile,
} from "../browser-model.ts"
import { makeModHost, savedMods, type SavedMod } from "../mods.ts"
import { decodeDecisions, decisionsReadable, notificationSites } from "../permissions.ts"
import { makeFaviconMemory } from "../favicon-memory.ts"
import { savedProfilesOf } from "../private.ts"
import { encodeSavedProfiles, profileDir, type ProfileMeta } from "../profiles.ts"
import {
	savedDarkSites,
	savedHistory,
	savedLiveFolders,
	savedPaletteMemory,
	savedPinnedExtensions,
} from "../saved.ts"
import { engineOf, noSiteEngines, savedSiteEngines } from "../site-engines.ts"
import { Storage } from "../storage.ts"
import { makeTimer } from "../timers.ts"
import { openVisitStore, type VisitStore } from "../visit-store.ts"
import { makeBrowserSync } from "./sync.ts"
import { BrowserPrefs } from "./BrowserPrefs.ts"
import { BrowserRuntime } from "./BrowserRuntime.ts"
import { makeProfileLifecycle } from "./profile-lifecycle.ts"
import { makeThemeStore } from "./theme-store.ts"
import { WindowChrome } from "./WindowChrome.ts"
import { makeWindowProfiles } from "./window-profiles.ts"

type StoreChanges = Parameters<NonNullable<Parameters<typeof makeBrowserStore>[0]>>[0]
type PermissionCheck = Parameters<SessionHandlers["checkPermission"]>[0]

const PREINSTALL = (process.env.BARK_EXTENSIONS ?? "").split(",").filter((id) => id !== "")

interface ProfileRegistryHooks {
	readonly registerTabPersistence?: (owner: Profile) => Effect.Effect<void, never, Scope.Scope>
	readonly changedTabPersistence?: (owner: Profile, changes?: StoreChanges) => void
	readonly settlePins?: (owner: Profile) => void
	readonly onDispatchOrderChanged?: (
		owner: Profile,
		action: BrowserAction,
		before: ReadonlyArray<Placed>,
		after: ReadonlyArray<Placed>,
	) => void
	readonly onModsContentChanged?: (
		owner: Profile,
		boosts: ReadonlyArray<Boost>,
		before: ReadonlyArray<SavedMod>,
	) => void
	readonly requestPermission?: (owner: Profile, request: PermissionRequest) => Effect.Effect<boolean>
	readonly checkPermission?: (owner: Profile, check: PermissionCheck) => boolean
	readonly chooseDisplay?: (request: DisplayRequest) => Effect.Effect<Option.Option<string>>
	readonly chooseDevice?: (request: DeviceRequest) => Effect.Effect<Option.Option<string>>
	readonly confirmPairing?: (pin: string | undefined) => Effect.Effect<boolean>
	readonly signIn?: (request: SignInRequest) => Effect.Effect<Option.Option<Credentials>>
	readonly download?: (item: Download, profileId: ProfileId, privateTo: ProfileId | null) => void
	readonly createExtensionTab?: (owner: Profile, url: string, active: boolean, source?: EngineName) => Page
	readonly selectExtensionTab?: (owner: Profile, page: Page) => void
	readonly removeExtensionTab?: (page: Page) => void
	readonly createExtensionWindow?: (
		owner: Profile,
		urls: ReadonlyArray<string>,
		source?: EngineName,
	) => void
	readonly approveExtensionInstall?: (request: ExtensionInstallRequest) => Effect.Effect<boolean>
	/** The Web Store's button in a page of `owner`'s asked for the extension `id`. */
	readonly installExtensionFromStore?: (owner: Profile, id: string) => void
	readonly extensionPopupOpened?: (
		session: Session,
		popup: ExtensionPopup,
		scope: Scope.Scope,
		isPrivate: boolean,
	) => void
	readonly extensionsChanged?: (owner: Profile) => void
	readonly sidePanelRequest?: (owner: Profile, request: SidePanelRequest) => void
	readonly selectProfile?: (next: Profile) => void
	readonly leaveProfile?: (target: Profile, reopenable: boolean) => void
	readonly forgetPrivate?: (id: ProfileId) => void
	readonly editTheme?: () => void
}

interface MutableProfileHooks {
	registerTabPersistence: (owner: Profile) => Effect.Effect<void, never, Scope.Scope>
	changedTabPersistence: (owner: Profile, changes?: StoreChanges) => void
	settlePins: (owner: Profile) => void
	onDispatchOrderChanged: (
		owner: Profile,
		action: BrowserAction,
		before: ReadonlyArray<Placed>,
		after: ReadonlyArray<Placed>,
	) => void
	onModsContentChanged: (
		owner: Profile,
		boosts: ReadonlyArray<Boost>,
		before: ReadonlyArray<SavedMod>,
	) => void
	requestPermission: (owner: Profile, request: PermissionRequest) => Effect.Effect<boolean>
	checkPermission: (owner: Profile, check: PermissionCheck) => boolean
	chooseDisplay: (request: DisplayRequest) => Effect.Effect<Option.Option<string>>
	chooseDevice: (request: DeviceRequest) => Effect.Effect<Option.Option<string>>
	confirmPairing: (pin: string | undefined) => Effect.Effect<boolean>
	signIn: (request: SignInRequest) => Effect.Effect<Option.Option<Credentials>>
	download: (item: Download, profileId: ProfileId, privateTo: ProfileId | null) => void
	createExtensionTab?: (owner: Profile, url: string, active: boolean, source?: EngineName) => Page
	selectExtensionTab: (owner: Profile, page: Page) => void
	removeExtensionTab: (page: Page) => void
	createExtensionWindow: (owner: Profile, urls: ReadonlyArray<string>, source?: EngineName) => void
	approveExtensionInstall: (request: ExtensionInstallRequest) => Effect.Effect<boolean>
	installExtensionFromStore: (owner: Profile, id: string) => void
	extensionPopupOpened: (
		session: Session,
		popup: ExtensionPopup,
		scope: Scope.Scope,
		isPrivate: boolean,
	) => void
	extensionsChanged: (owner: Profile) => void
	sidePanelRequest: (owner: Profile, request: SidePanelRequest) => void
	selectProfile: (next: Profile) => void
	leaveProfile: (target: Profile, reopenable: boolean) => void
	forgetPrivate: (id: ProfileId) => void
	editTheme: () => void
}

export class ProfileRegistry extends Context.Service<ProfileRegistry>()("bark/browser/ProfileRegistry", {
	make: Effect.gen(function* () {
		const runtime = yield* BrowserRuntime
		const browserPrefs = yield* BrowserPrefs
		const chrome = yield* WindowChrome
		const storage = yield* Storage
		const desktop = yield* Desktop
		const arc = yield* Arc
		const archiveStore = yield* ArchiveStore

		const {
			engine,
			routes,
			chromiumSites,
			browserScope,
			runFork,
			write,
			userData,
			tearingDown,
			cell,
			publish,
		} = runtime
		const {
			files: { themes: themesFile, profiles: profilesFile },
			sharedSiteEngines,
			initialThemes,
			savedProfiles,
		} = browserPrefs
		const { window, overlays, toasts, menus, openPalette, notify } = chrome

		const profiles: Array<Profile> = []
		/** The profile each window shows. The main window's is set once `boot()` starts the saved ones. */
		const windowProfiles = makeWindowProfiles<Profile>()
		/** The last profile on screen that was not the Private one, which `publicProfile` falls back to. */
		let lastPublic: ProfileId = savedProfiles.active
		/** Set once saved tabs finish restoring at launch, so startup does not rewrite `favoriteOrder`. */
		let restored = false

		/** The profile on screen in the main window. */
		const current = (): Profile => {
			const active = windowProfiles.shownIn(MAIN_WINDOW)
			if (active === undefined) throw new Error("ProfileRegistry read before boot")
			return active
		}

		const profileOf = (id: ProfileId) => profiles.find((each) => each.id === id)

		/** The Private profile a page or download of `owner`'s belongs to, or `null` for any other. */
		const privateTo = (owner: Profile) => (owner.private ? owner.id : null)

		/** The profile on screen, or while that is the Private one, the one shown before it. */
		const publicProfile = (): Profile => {
			const cur = current()
			return !cur.private
				? cur
				: (profiles.find((each) => each.id === lastPublic) ??
						profiles.find((each) => !each.private) ??
						cur)
		}

		/** The Private profile is never in `profiles.json`; while it is on screen, the one before it is active. */
		const saveProfiles = () =>
			write(profilesFile, encodeSavedProfiles(savedProfilesOf(profiles, current().id, lastPublic)))

		/** The themes, and which one shows (`browser/theme-store.ts`). */
		const themeStore = makeThemeStore({
			cell,
			timer: yield* makeTimer,
			initial: initialThemes,
			save: (text) => storage.save(themesFile, text),
			read: storage.read,
			wearsPrivate: () => current().private,
			wear: (id) => {
				const cur = current()
				if (cur.themeId === id) return
				cur.themeId = id
				saveProfiles()
			},
			arcSidebar: arc.sidebarFile,
			pickArcSidebar: desktop
				.pickFile(window, {
					title: "Import Themes from Arc",
					message:
						"Arc isn't installed here. Choose Arc's StorableSidebar.json, from ~/Library/Application Support/Arc on a Mac that has it.",
					button: "Import",
					filter: { name: "Arc sidebar", extensions: ["json"] },
				})
				.pipe(Effect.map(Option.getOrUndefined)),
			notify: (message, detail) => notify(message, detail),
			openEditor: () => {
				if (!Overlay.guards.ThemeEditor(overlays.current()))
					overlays.open(Overlay.cases.ThemeEditor.make({}))
			},
		})

		/** Puts `next` on screen as the active profile, in its own theme. */
		const showProfile = (next: Profile) => {
			overlays.closeIfShowing("History")
			const shown = overlays.current()
			if (Overlay.guards.Palette(shown) && shown.mod) overlays.close()
			windowProfiles.show(MAIN_WINDOW, next)
			// `themes.json` keeps which theme shows, and the Private profile's is never kept.
			themeStore.show(next.themeId, !next.private)
			if (!next.private) lastPublic = next.id
			saveProfiles()
		}

		/**
		 * The engine the page's site opens in for the profile on screen: by the site's rule in one window, by
		 * the toggle otherwise.
		 */
		const siteEngine = (page: URL): EngineName =>
			routes
				? engineOf(current().siteEngines.choices, page.href, routes.names)
				: chromiumSites.has(page.origin)
					? "Chromium"
					: "WebKit"

		/** Keeps the profile's choices of engine in its own folder; the Private profile keeps none. */
		const saveSiteEngines = (owner: Profile) => {
			if (!owner.private)
				write(join(owner.dir, savedSiteEngines.name), savedSiteEngines.write(owner.siteEngines))
		}

		/**
		 * Empties the HTTP cache of `owner`, its cookies and storage kept, then reloads `reload` past what
		 * is left of it: the palette's Clear Cache and Clear Cache and Hard Reload.
		 */
		const clearCache = (owner: Profile, reload: Page | undefined) => {
			void runFork(
				owner.session.clearCache.pipe(
					Effect.andThen(
						Effect.sync(() => {
							if (reload === undefined) toasts.show("ClearedCache")
							else reload.reloadIgnoringCache()
						}),
					),
					Effect.catch((error) => Effect.logWarning("Could not clear the cache", error)),
					Effect.withSpan("Browser.clearCache"),
				),
			)
		}

		const hooks: MutableProfileHooks = {
			registerTabPersistence: () => Effect.void,
			changedTabPersistence: () => {},
			settlePins: () => {},
			onDispatchOrderChanged: () => {},
			onModsContentChanged: () => {},
			requestPermission: () => Effect.succeed(false),
			checkPermission: () => false,
			chooseDisplay: () => Effect.succeedNone,
			chooseDevice: () => Effect.succeedNone,
			confirmPairing: () => Effect.succeed(false),
			signIn: () => Effect.succeedNone,
			download: () => {},
			selectExtensionTab: () => {},
			removeExtensionTab: () => {},
			createExtensionWindow: () => {},
			approveExtensionInstall: () => Effect.succeed(false),
			installExtensionFromStore: () => {},
			extensionPopupOpened: () => {},
			extensionsChanged: () => {},
			sidePanelRequest: () => {},
			selectProfile: (next) => showProfile(next),
			leaveProfile: () => {},
			forgetPrivate: () => {},
			editTheme: () => {},
		}

		const REQUIRED_HOOKS: ReadonlyArray<keyof ProfileRegistryHooks> = [
			"registerTabPersistence",
			"changedTabPersistence",
			"settlePins",
			"onDispatchOrderChanged",
			"onModsContentChanged",
			"requestPermission",
			"checkPermission",
			"chooseDisplay",
			"chooseDevice",
			"confirmPairing",
			"signIn",
			"download",
			"createExtensionTab",
			"selectExtensionTab",
			"removeExtensionTab",
			"createExtensionWindow",
			"approveExtensionInstall",
			"installExtensionFromStore",
			"extensionPopupOpened",
			"extensionsChanged",
			"sidePanelRequest",
			"selectProfile",
			"leaveProfile",
			"forgetPrivate",
			"editTheme",
		]
		const registered = new Set<string>()
		const registerHooks = (next: ProfileRegistryHooks) => {
			for (const [key, value] of Object.entries(next)) if (value !== undefined) registered.add(key)
			if (next.registerTabPersistence) hooks.registerTabPersistence = next.registerTabPersistence
			if (next.changedTabPersistence) hooks.changedTabPersistence = next.changedTabPersistence
			if (next.settlePins) hooks.settlePins = next.settlePins
			if (next.onDispatchOrderChanged) hooks.onDispatchOrderChanged = next.onDispatchOrderChanged
			if (next.onModsContentChanged) hooks.onModsContentChanged = next.onModsContentChanged
			if (next.requestPermission) hooks.requestPermission = next.requestPermission
			if (next.checkPermission) hooks.checkPermission = next.checkPermission
			if (next.chooseDisplay) hooks.chooseDisplay = next.chooseDisplay
			if (next.chooseDevice) hooks.chooseDevice = next.chooseDevice
			if (next.confirmPairing) hooks.confirmPairing = next.confirmPairing
			if (next.signIn) hooks.signIn = next.signIn
			if (next.download) hooks.download = next.download
			if (next.createExtensionTab) hooks.createExtensionTab = next.createExtensionTab
			if (next.selectExtensionTab) hooks.selectExtensionTab = next.selectExtensionTab
			if (next.removeExtensionTab) hooks.removeExtensionTab = next.removeExtensionTab
			if (next.createExtensionWindow) hooks.createExtensionWindow = next.createExtensionWindow
			if (next.approveExtensionInstall) hooks.approveExtensionInstall = next.approveExtensionInstall
			if (next.installExtensionFromStore)
				hooks.installExtensionFromStore = next.installExtensionFromStore
			if (next.extensionPopupOpened) hooks.extensionPopupOpened = next.extensionPopupOpened
			if (next.extensionsChanged) hooks.extensionsChanged = next.extensionsChanged
			if (next.sidePanelRequest) hooks.sidePanelRequest = next.sidePanelRequest
			if (next.selectProfile) hooks.selectProfile = next.selectProfile
			if (next.leaveProfile) hooks.leaveProfile = next.leaveProfile
			if (next.forgetPrivate) hooks.forgetPrivate = next.forgetPrivate
			if (next.editTheme) hooks.editTheme = next.editTheme
		}
		const verifyHooks = () => {
			const missing = REQUIRED_HOOKS.filter((name) => !registered.has(name))
			if (missing.length > 0)
				throw new Error(`ProfileRegistry missing required hooks: ${missing.join(", ")}`)
		}

		/**
		 * Starts a profile: its session with the Chrome user agent, its extensions host and the Chrome Web
		 * Store, its site permissions, and what it `saved`. Its tabs are opened by the caller, and `ready`
		 * installs the Web Store and loads its extensions.
		 */
		const makeProfile = Effect.fn("Browser.makeProfile")(function* (
			{ id, name, themeId, icon, pinnedCollapsed }: ProfileMeta,
			saved: SavedProfile,
			isPrivate = false,
		) {
			const dir = profileDir(userData, id)
			const lender = isPrivate ? publicProfile() : undefined
			/** Set once the session is made: its handlers are called only after. */
			let owner!: Profile
			const scope = yield* Scope.fork(browserScope)
			// Every visit, in a database of its own beside the profile; `history.json` keeps the recent ones.
			let journal: VisitStore | undefined
			let recentHistory = saved.history
			if (!isPrivate && !storage.isSealed(dir)) {
				journal = yield* Effect.acquireRelease(
					Effect.try(() => {
						const store = openVisitStore(dir, saved.history)
						try {
							recentHistory = store.recent(saved.history)
							return store
						} catch (error) {
							store.close()
							throw error
						}
					}),
					(store) => Effect.sync(() => store.close()),
				).pipe(
					Scope.provide(scope),
					Effect.catch(() =>
						Effect.logWarning("Could not open browsing history").pipe(Effect.as(undefined)),
					),
				)
			}
			const profileSession = yield* engine
				.createSession(
					{
						profile: id,
						storage: isPrivate ? "Memory" : "Persistent",
						profilePath: dir,
						extensionsPath: isPrivate
							? join(privateExtensionsRoot(userData), id)
							: (extensionsPathOf({ id, dir }) ?? join(userData, "Extensions")),
						preinstall: isPrivate ? [] : PREINSTALL,
						borrowedExtensionsPath:
							lender === undefined
								? undefined
								: (extensionsPathOf(lender) ?? join(userData, "Extensions")),
					},
					{
						requestPermission: (request) => hooks.requestPermission(owner, request),
						checkPermission: (check) => hooks.checkPermission(owner, check),
						chooseDisplay: (request) => hooks.chooseDisplay(request),
						chooseDevice: (request) => hooks.chooseDevice(request),
						confirmPairing: (pin) => hooks.confirmPairing(pin),
						signIn: (request) => hooks.signIn(request),
						download: (item) => hooks.download(item, id, isPrivate ? id : null),
						storageChanged: () => {
							if (windowProfiles.isShown(id) && overlays.current()?._tag === "Settings")
								publish()
						},
						extensions: {
							createTab: (url, isActive, source) => {
								if (hooks.createExtensionTab === undefined)
									throw new Error("Extension tab hook not registered")
								return hooks.createExtensionTab(owner, url, isActive, source)
							},
							selectTab: (page) => hooks.selectExtensionTab(owner, page),
							removeTab: (page) => hooks.removeExtensionTab(page),
							createWindow: (urls, source) => hooks.createExtensionWindow(owner, urls, source),
							approveInstall: (request) => hooks.approveExtensionInstall(request),
							requestInstall: (extension) => hooks.installExtensionFromStore(owner, extension),
						},
					},
				)
				.pipe(Scope.provide(scope))

			let hadPinned = false
			const store = makeBrowserStore((changes) => {
				hooks.settlePins(owner)
				const hasPinned = store.state.pinnedTree.length > 0
				if (hadPinned && !hasPinned && owner.pinnedCollapsed) {
					owner.pinnedCollapsed = false
					saveProfiles()
				}
				hadPinned = hasPinned
				hooks.changedTabPersistence(owner, changes)
				publish()
			})

			owner = {
				dispatch: (action) => {
					const before = store.state.order
					const changed = store.dispatch(action)
					if (before === store.state.order || action._tag === "Restore") return changed
					hooks.onDispatchOrderChanged(owner, action, before, store.state.order)
					return changed
				},
				get order() {
					return store.state.order
				},
				get pinnedTree() {
					return store.state.pinnedTree
				},
				get activeTabId() {
					return selectedIn(store.state, MAIN_WINDOW)
				},
				get selected() {
					return store.state.selected
				},
				get splits() {
					return store.state.splits
				},
				get closed() {
					return store.state.closed
				},
				id,
				private: isPrivate,
				name,
				themeId,
				icon,
				pinnedCollapsed: pinnedCollapsed ?? false,
				dir,
				session: profileSession,
				extensionInstall: null,
				scope,
				liveFolders: saved.liveFolders,
				journal,
				history: recentHistory,
				palette: saved.palette,
				icons: yield* makeFaviconMemory(),
				pinned: Option.getOrElse(saved.pinned, (): ReadonlySet<string> => new Set()),
				decisions: saved.decisions,
				mods: yield* makeModHost({
					initial: saved.mods,
					publish,
					storage: isPrivate
						? undefined
						: {
								save: (text) => storage.save(join(dir, savedMods.name), text),
								saveNow: (text) => storage.saveNow(join(dir, savedMods.name), text),
							},
					changed: (before, after) => {
						if (
							before.some((mod) => mod.manifest.content) ||
							after.some((mod) => mod.manifest.content)
						)
							hooks.onModsContentChanged(owner, owner.boosts, before)
					},
				}).pipe(Scope.provide(scope)),
				boosts: saved.boosts,
				siteEngines: saved.siteEngines,
				darkSites: saved.darkSites,
				adding: null,
			}

			if (saved.decisions.length > 0)
				profileSession.setNotificationSites?.(notificationSites(saved.decisions))
			yield* hooks.registerTabPersistence(owner).pipe(Scope.provide(scope))
			if (engine.capabilities.extensions)
				yield* Stream.runForEach(profileSession.extensions.popups, (popup) =>
					Effect.sync(() => hooks.extensionPopupOpened(profileSession, popup, scope, isPrivate)),
				).pipe(Effect.forkIn(scope))
			yield* Stream.runForEach(profileSession.extensions.changes, () =>
				Effect.sync(() => {
					hooks.extensionsChanged(owner)
					publish()
				}),
			).pipe(Effect.forkIn(scope))
			yield* Stream.runForEach(profileSession.extensions.sidePanels, (request) =>
				Effect.sync(() => hooks.sidePanelRequest(owner, request)),
			).pipe(Effect.forkIn(scope))

			const ready = Effect.gen(function* () {
				owner.mods.start()
				yield* profileSession.ready
				if (lender !== undefined) {
					owner.pinned = new Set([...lender.pinned, ...owner.pinned])
					return publish()
				}
				if (Option.isNone(saved.pinned)) {
					owner.pinned = new Set(profileSession.extensions.list().map((each) => each.id))
					yield* storage.save(
						pinnedExtensionsFile(owner),
						savedPinnedExtensions.write(owner.pinned),
					)
				}
			})

			// The Private profile stays last, after any profile made while it is open.
			const privateAt = profiles.findIndex((each) => each.private)
			if (isPrivate || privateAt === -1) profiles.push(owner)
			else profiles.splice(privateAt, 0, owner)
			return { owner, ready }
		})

		/** Makes the profile's directory, reads what it saved there, and starts it. */
		const startProfile = Effect.fn("Browser.startProfile")(function* (meta: ProfileMeta) {
			const dir = profileDir(userData, meta.id)
			yield* storage.makeDirectory(dir)
			yield* archiveStore.open(meta.id, dir)
			return yield* makeProfile(meta, {
				liveFolders: savedLiveFolders.read(
					yield* storage.load(join(dir, savedLiveFolders.name), savedLiveFolders.readable),
				),
				pinned: savedPinnedExtensions.read(
					yield* storage.load(
						join(dir, savedPinnedExtensions.name),
						savedPinnedExtensions.readable,
					),
				),
				decisions: decodeDecisions(
					yield* storage.load(join(dir, "site-permissions.json"), decisionsReadable),
				),
				history: savedHistory.read(
					yield* storage.load(join(dir, savedHistory.name), savedHistory.readable),
				),
				palette: savedPaletteMemory.read(
					yield* storage.load(join(dir, savedPaletteMemory.name), savedPaletteMemory.readable),
				),
				mods: savedMods.read(yield* storage.load(join(dir, savedMods.name), savedMods.readable)),
				boosts: savedBoosts.read(
					yield* storage.load(join(dir, savedBoosts.name), savedBoosts.readable),
				),
				siteEngines: Option.match(
					Option.fromUndefinedOr(
						yield* storage.load(join(dir, savedSiteEngines.name), savedSiteEngines.readable),
					),
					{
						onNone: () => (meta.id === DEFAULT_PROFILE_ID ? sharedSiteEngines : noSiteEngines),
						onSome: (text) => savedSiteEngines.read(text),
					},
				),
				darkSites: savedDarkSites.read(
					yield* storage.load(join(dir, savedDarkSites.name), savedDarkSites.readable),
				),
			})
		})

		/** Profiles coming and going (`browser/profile-lifecycle.ts`). */
		const lifecycle = yield* makeProfileLifecycle({
			profiles,
			current,
			publicProfile,
			userData,
			start: startProfile,
			make: makeProfile,
			runFork,
			tearingDown,
			select: (next) => hooks.selectProfile(next),
			openPalette: () => openPalette("NewTab"),
			overlay: overlays.current,
			openOverlay: overlays.open,
			closeOverlay: overlays.close,
			leave: (target, reopenable) => hooks.leaveProfile(target, reopenable),
			saveProfiles,
			publish,
			forgetPrivate: (id) => hooks.forgetPrivate(id),
			closeArchive: (id) => archiveStore.close(id),
			confirmDelete: (target) =>
				desktop
					.ask(window, {
						kind: "Warning",
						message: `Delete “${target.name}”?`,
						detail: "Its tabs close, and its cookies, history and extensions are deleted. This cannot be undone.",
						buttons: ["Delete Profile", "Cancel"],
						defaultButton: 1,
						cancelButton: 1,
					})
					.pipe(Effect.map((response) => response === 0)),
			popupMenu: menus.popup,
			editTheme: () => hooks.editTheme(),
		})

		const boot = Effect.gen(function* () {
			// A Private profile's extensions a crash left behind.
			yield* storage.removeDirectory(privateExtensionsRoot(userData))
			const started = yield* Effect.forEach(savedProfiles.profiles, startProfile)
			const first = profileOf(savedProfiles.active) ?? started[0]?.owner
			if (first === undefined)
				return yield* Effect.die("readProfiles always gives at least one profile")
			windowProfiles.show(MAIN_WINDOW, first)
			return { started, first }
		})

		return {
			profiles,
			current,
			browserSync: makeBrowserSync(() => current().private),
			lastPublic: () => lastPublic,
			profileOf,
			privateTo,
			publicProfile,
			saveProfiles,
			themeStore,
			showProfile,
			siteEngine,
			saveSiteEngines,
			clearCache,
			startProfile,
			lifecycle,
			boot,
			registerHooks,
			verifyHooks,
			isRestored: () => restored,
			markRestored: () => {
				restored = true
			},
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
