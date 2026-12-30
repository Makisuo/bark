/**
 * Bark on a portable host: the browser's engine, windows, UI and desktop, over a line to the chrome that
 * draws the browser (`ChromeTransport`) and a line to each engine that draws pages (`PageTransport`). Each
 * of the four is a layer of its own (`portableEngine`, `windows.ts`, `ui.ts`, `desktop.ts`), over the views
 * they share (`views.ts`). Every engine supplies a `PageEngine` that
 * `portableEngine` makes over its own line, with what it does that another does not in its `EngineHooks`;
 * `engines` composes those the platform has into the browser's.
 */
import { Context, Effect, FiberSet, Layer, Option, Schema } from "effect"
import { constVoid } from "effect/Function"
import { createHash, randomBytes } from "node:crypto"
import {
	type CertificateHandlers,
	type ContentRules,
	type CookieDetails,
	PageEngine,
	type EngineCapabilities,
	type EngineDefinition,
	type ProcessGone,
	type ExtensionRuntime,
	type PageMenu,
	type EngineSession,
	type EngineSessionHandlers,
	type NotificationSites,
	type SessionOptions,
	SessionFailed,
	type View,
} from "@bark/engine"
import {
	ChromeTransport,
	type ChromeTransportDefinition,
	Event,
	events,
	type ExtensionsRequest,
	PAGE_FEATURES,
	PageTransport,
	type PageTransportDefinition,
	RequestFailed,
	type Transport,
} from "./transport.ts"
import { inspectStorage, inspectFrames, isolatedStorage, tabStorage } from "./local-storage.ts"
import { makePageMenus } from "./page-menu.ts"
import { portableAutomation } from "./automation.ts"
import { makeDownloads } from "./downloads.ts"
import { makeQuestions } from "./questions.ts"
import { makeSiteZooms, siteZoomFile, type SiteZooms } from "../../content/zoom.ts"
import { Cookie, decodeCookies } from "../../content/cookies.ts"
import { CookieKey, ProfileStore } from "../../content/profile-store.ts"
import { HostViews, PortableHost, PortableViews } from "./views.ts"
import { composeEngines } from "../../content/compose.ts"
import { portableWindows } from "./windows.ts"
import { portableUi } from "./ui.ts"
import { type HostDesktop, portableDesktop } from "./desktop.ts"

/**
 * What one engine on a portable host does that another does not: the seams a new engine fills in
 * (`docs/engines.md`). Each is optional: an engine that leaves one out does without it.
 */
export interface EngineHooks {
	/** Opt out when the transport has no cookie commands. */
	readonly cookies?: false | "changes"
	readonly localStorage?: boolean
	readonly inspectStorage?: boolean
	readonly sessionStorage?: boolean
	/** Runs packages supplied by the profile catalog on this adapter’s pages. */
	readonly extensionRuntime?: (context: ExtensionsContext) => ExtensionRuntime
	readonly privateExtensions?: boolean
	/** Whether every store on disk of the engine's is under the browser's folder, and goes when it does. */
	readonly storesUnderRoot?: boolean
	readonly extensionTab?: boolean
	/**
	 * Whether the engine plays Widevine's protected media; `Unsupported` otherwise. Read each time it is
	 * asked, so an engine whose module arrives while it runs says so with a getter.
	 */
	readonly widevine?: EngineCapabilities["widevine"]
	/** What the engine says it is made of, for About Bark (`EngineDefinition.runtimeVersions`). */
	readonly runtimeVersions?: Readonly<Record<string, string>>
	/**
	 * The name of the store on disk a persistent profile keeps its website data in: the same each launch
	 * for the profile in this browser's folder (`root`), and different in another's. A hash of both,
	 * unless the engine names its stores its own way.
	 */
	readonly storeIdOf?: (root: string, profile: string) => string
	/**
	 * The engine's processes that went, for an engine that tells of more than its pages' renderers; by
	 * default, the renderer of each page whose host says it crashed (`Crash`).
	 */
	readonly processesGone?: EngineDefinition["processesGone"]
	/**
	 * The fields of the `blocking` command that gives the engine's pages Bark's ad and tracker blocking, in
	 * the form its native side reads, made from the browser's folder (`root`); by default the rules as they
	 * are. The engine counts what it blocks when it says so (`countsBlocked`).
	 */
	readonly contentRules?: (rules: ContentRules, root: string) => Readonly<Record<string, unknown>>
	readonly countsBlocked?: boolean
}

/** What an engine's extensions have of the profile's session they run in (`EngineHooks.extensionRuntime`). */
export interface ExtensionsContext {
	readonly options: SessionOptions
	readonly handlers: EngineSessionHandlers["extensions"]
	/** The browser's folder. */
	readonly root: string
	/** Asks the engine's native side of the profile's extensions. */
	// BOUNDARY: the native side's answer, which the engine's extensions decode.
	readonly request: (request: ExtensionsRequest) => Effect.Effect<unknown, RequestFailed>
	/** Lifecycle of a browser tab exposed to this runtime. */
	readonly tab: (action: "attach" | "select" | "detach", page: number, window: number) => void
	/**
	 * A page of the profile's, in no window, which the session closes with it: an extension's popup, which
	 * `page` may say is no tab (`popup`) and give a script to run before each document's own (`script`).
	 */
	readonly createView: (
		extensionPopup?: { extension: string; page: number },
		page?: { readonly script?: string; readonly popup?: boolean },
	) => View
	/** Runs what is not waited for, for as long as the session. */
	readonly runFork: <A, E>(effect: Effect.Effect<A, E>) => unknown
}

/**
 * Every profile's site zooms (`zoom.ts`), one store for the host: each engine's session of a profile opens
 * it, and the engines of a platform share the profile's sizes and the one file they are kept in.
 */
class SiteZoomStore extends Context.Service<SiteZoomStore, ReturnType<typeof makeSiteZooms>>()(
	"bark/SiteZoomStore",
) {
	static readonly layer = Layer.effect(
		SiteZoomStore,
		Effect.gen(function* () {
			const { root, persistent } = yield* PortableHost
			return makeSiteZooms(persistent ? siteZoomFile(root) : undefined)
		}),
	)
}

/** A store's name from the folder and the profile, for an engine that has no way of its own. */
const hashedStore = (root: string, profile: string) =>
	createHash("sha256").update(`${root}\0${profile}`).digest("hex").slice(0, 32)

/**
 * The engine of a portable host (`PageEngine`): the pages of the engine's line, their sessions, downloads
 * and questions, and agent control's pages where the engine can be driven. What is the engine's own and
 * not every engine's comes in `hooks`.
 */
const portableEngine = (name: string, hooks: EngineHooks = {}) =>
	Layer.effect(
		PageEngine,
		Effect.gen(function* () {
			const transport = yield* PageTransport
			const views = yield* PortableViews
			const host = yield* PortableHost
			const { root } = host
			const persistent =
				host.persistent || (host.persistentUnderRoot === true && hooks.storesUnderRoot === true)
			const runFork = yield* FiberSet.makeRuntime()
			const owners = new Map<string, Set<View>>()
			/** Each session's store on disk, or `null` for one in memory. */
			const stores = new Map<string, string | null>()
			/** What each open session does with a download that starts in its profile. */
			const downloadHandlers = new Map<string, EngineSessionHandlers["download"]>()
			const downloads = makeDownloads(
				transport,
				(profile) => downloadHandlers.get(profile),
				(id) => views.entry(id)?.view.page,
			)
			/** What each open session answers its pages. */
			const sessions = new Map<string, EngineSessionHandlers>()
			const pageMenus = makePageMenus(transport)
			/** A page's renderer that went unasked (`Engine.processesGone`). */
			const renderersGone = events<ProcessGone>()
			const zooms = yield* SiteZoomStore
			/**
			 * Each open session's zooms. A site made another size (or cleared) in any engine is resized in
			 * every matching page of the profile here, and no other page changes.
			 */
			const siteZooms = new Map<string, SiteZooms>()
			const stopZooms = zooms.subscribe((profile, site) => {
				const sites = siteZooms.get(profile)
				if (sites === undefined) return
				for (const [id, entry] of views.entries())
					if (
						views.profileOf(id) === profile &&
						(site === undefined || sites.site(entry.view.page.url()) === site)
					)
						entry.resize()
			})
			yield* Effect.addFinalizer(() => Effect.sync(stopZooms))
			const zoomsOf = (profile: string): SiteZooms | undefined => siteZooms.get(profile)
			let certificates: CertificateHandlers | undefined
			const questions = makeQuestions(
				transport,
				runFork,
				(id) => {
					const page = views.entry(id)?.view.page
					const handlers = sessions.get(views.profileOf(id) ?? "")
					return page === undefined || handlers === undefined ? undefined : { page, handlers }
				},
				() => certificates,
			)
			/** The rules the native side last heard in full. */
			let sent: ContentRules | undefined
			/**
			 * The rules for every page; only the paused sites when they alone changed (`ContentBlocking` keeps
			 * the same lists and scripts), so a pause sends no list or script again.
			 */
			const sendRules = (rules: ContentRules) => {
				const pausedAlone =
					sent !== undefined &&
					sent.network === rules.network &&
					sent.blocked === rules.blocked &&
					sent.allowed === rules.allowed &&
					sent.exceptions === rules.exceptions &&
					sent.pageScript === rules.pageScript &&
					sent.isolatedScript === rules.isolatedScript
				if (pausedAlone) {
					transport.send({ op: "blockingPaused", id: 0, paused: rules.paused })
					return
				}
				sent = rules
				transport.send({ op: "blocking", id: 0, ...(hooks.contentRules?.(rules, root) ?? rules) })
			}
			/**
			 * The blocking rules given before the engine made a page, sent again in full with its first: a native
			 * side that starts its engine with its first window may not have heard them, so the pause-only
			 * update would not do.
			 */
			let rulesBeforePages: ContentRules | undefined
			let madePage = false
			/** A page in the profile's session, which the session closes with it. */
			const create = (
				profile: string,
				extensionPopup?: { extension: string; page: number },
				extensionTab = false,
				page: { readonly script?: string; readonly popup?: boolean } = {},
			) => {
				if (!madePage) {
					madePage = true
					if (rulesBeforePages !== undefined) {
						sent = undefined
						sendRules(rulesBeforePages)
					}
					rulesBeforePages = undefined
				}
				const view: View = views.create(profile, {
					store: stores.get(profile) ?? null,
					extensionTab,
					...(extensionPopup && { extensionPopup }),
					...page,
					zooms: zoomsOf(profile),
					forget: () => owners.get(profile)?.delete(view),
				})
				owners.get(profile)?.add(view)
				return view
			}
			const stop = transport.listen(
				Event.matchOrElse(
					{
						Download: downloads.started,
						DownloadProgress: downloads.progressed,
						DownloadDone: downloads.ended,
						SignIn: questions.signIn,
						Certificate: questions.certificate,
						ClientCertificate: questions.clientCertificate,
						External: questions.external,
						Permission: questions.permission,
						Navigating: questions.navigating,
						CookiesChanged: ({ profile }) => sessions.get(profile)?.cookiesChanged(),
						MenuItem: pageMenus.chosen,
						// A page's own renderer, which crash recovery reloads.
						Crash: ({ id, reason }) => {
							if (views.profileOf(id) !== undefined)
								renderersGone.emit({ process: "Renderer", reason: reason ?? "crashed" })
						},
					},
					constVoid,
				),
			)
			yield* Effect.addFinalizer(() => Effect.sync(stop))
			const features = transport.features ?? []
			const storeIdOf = hooks.storeIdOf ?? hashedStore
			return PageEngine.of({
				name,
				version: transport.name,
				runtimeVersions: hooks.runtimeVersions ?? {},
				capabilities: {
					asksToLeave: transport.asksToLeave === true,
					downloadsWithoutPage: transport.downloadsWithoutPage === true,
					extensions:
						hooks.extensionRuntime !== undefined &&
						(persistent || hooks.privateExtensions === true),
					isolatedWorlds: transport.isolatedWorlds,
					pictureInPicture: features.includes("PictureInPicture"),
					// An engine's Widevine may become ready while it runs (`EngineHooks.widevine`).
					get widevine() {
						return hooks.widevine ?? "Unsupported"
					},
					countsBlocked: hooks.countsBlocked ?? false,
					unsupported: [
						...PAGE_FEATURES.filter((feature) => !features.includes(feature)),
						...(transport.drive ? [] : (["AgentControl"] as const)),
					],
				},
				processesGone: hooks.processesGone ?? renderersGone.stream,
				// Agent control's offscreen pages and scripts, on a host that makes them for it.
				automation:
					transport.drive !== undefined && transport.automates === true
						? portableAutomation(
								transport,
								create,
								(page, fields) =>
									views.entry(page.id)?.agent(fields) ??
									Effect.fail(new RequestFailed({ cause: "The page closed" })),
							)
						: undefined,
				setContentRules: (rules) => {
					if (!madePage) rulesBeforePages = rules
					sendRules(rules)
				},
				handleCertificates: (handlers) =>
					Effect.acquireRelease(
						Effect.sync(() => {
							certificates = handlers
						}),
						() =>
							Effect.sync(() => {
								if (certificates === handlers) certificates = undefined
							}),
					),
				createPageView: (session) =>
					create(
						session.profile,
						undefined,
						hooks.extensionTab === true && session.extensionRuntime !== undefined,
					),
				createSession: (options, handlers) => {
					const { profile, storage } = options
					return Effect.acquireRelease(
						Effect.sync(() => {
							owners.set(profile, new Set<View>())
							const store =
								persistent && storage === "Persistent" ? storeIdOf(root, profile) : null
							stores.set(profile, store)
							siteZooms.set(profile, zooms.open(profile, store !== null))
							downloadHandlers.set(profile, handlers.download)
							sessions.set(profile, handlers)
							const clear = (cache: boolean, origin?: string) =>
								transport.request({ op: "clear", profile, store, id: 0, origin, cache }).pipe(
									Effect.tap(() =>
										Effect.sync(() => !cache && zooms.clear(profile, origin)),
									),
									Effect.asVoid,
									Effect.mapError((cause) => new SessionFailed({ cause })),
								)
							const changes = (after: string | null) =>
								transport.request({ op: "cookies", profile, store, id: 0, after }).pipe(
									Effect.flatMap(
										Schema.decodeUnknownEffect(
											Schema.Struct({
												base: Schema.NullOr(Schema.String),
												cursor: Schema.String,
												cookies: Schema.Array(Cookie),
											}),
										),
									),
									Effect.mapError((cause) => new SessionFailed({ cause })),
								)
							const cookies = transport.request({ op: "cookies", profile, store, id: 0 }).pipe(
								Effect.flatMap(decodeCookies),
								Effect.mapError((cause) => new SessionFailed({ cause })),
							)
							const setCookies = (list: ReadonlyArray<CookieDetails>) =>
								transport
									.request({ op: "setCookies", profile, store, id: 0, cookies: list })
									.pipe(
										Effect.asVoid,
										Effect.mapError((cause) => new SessionFailed({ cause })),
									)
							const extensionContext: ExtensionsContext = {
								options,
								handlers: handlers.extensions,
								root,
								request: (request) =>
									transport.request({
										op: "extensions",
										id: 0,
										profile,
										store,
										...request,
									}),
								tab: (action, page, window) =>
									transport.send({
										op: "extensionTab",
										id: 0,
										profile,
										store,
										action,
										page,
										window,
									}),
								createView: (popup, page) => create(profile, popup, false, page),
								runFork,
							}
							const runtime =
								hooks.privateExtensions || store !== null
									? hooks.extensionRuntime?.(extensionContext)
									: undefined
							const session: EngineSession = {
								profile,

								...(runtime && { extensionRuntime: runtime }),
								ready: Effect.void,
								clearData: (origin) => clear(false, origin),
								clearSiteData: clear(false),
								clearCache: clear(true),
								...(hooks.inspectStorage &&
									transport.isolatedWorlds && { inspectStorage, inspectFrames }),
								...(hooks.sessionStorage &&
									transport.isolatedWorlds && { sessionStorage: tabStorage }),
								...(hooks.localStorage &&
									transport.isolatedWorlds && { localStorage: isolatedStorage }),
								...(hooks.cookies !== false && {
									cookieJar: {
										read: cookies,
										write: setCookies,
										...(hooks.cookies === "changes" && { changes }),
									},
								}),
								download: (url) =>
									transport.send({ op: "download", id: 0, profile, store, url }),
								setPageMenu: Option.some((menu: PageMenu) => pageMenus.set(profile, menu)),
								...(transport.features?.includes("WebNotifications") && {
									setNotificationSites: (sites: NotificationSites) =>
										transport.send({ op: "notificationSites", id: 0, profile, ...sites }),
								}),
							}
							return session
						}),
						() =>
							Effect.sync(() => {
								for (const view of owners.get(profile) ?? []) view.page.close()
								owners.delete(profile)
								stores.delete(profile)
								siteZooms.delete(profile)
								zooms.close(profile)
								downloadHandlers.delete(profile)
								sessions.delete(profile)
								pageMenus.forget(profile)
								transport.send({ op: "retire", id: 0, profile })
							}),
					)
				},
			})
		}),
	)

/** An engine as a platform has it: its name, what is its own (`EngineHooks`), and the line to its pages. */
export interface PlatformEngine {
	readonly name: string
	readonly hooks?: EngineHooks
	readonly transport: PageTransportDefinition
}

/**
 * One adapter's `PageEngine`, over its own line and with pages of its own: every engine's is made so. Its views
 * are its own (`fresh`), not the first engine's that a layer built once would give every engine.
 */
const engineOn = ({ name, hooks, transport }: PlatformEngine) =>
	portableEngine(name, hooks).pipe(
		Layer.provide(Layer.fresh(PortableViews.layer)),
		Layer.provide(Layer.succeed(PageTransport, PageTransport.of(transport))),
	)

/** A renderer may own its transport and lifetime. Use HostViews.nextId for
 * views that participate in the host window stack. */
export interface PageAdapter {
	readonly name: string
	readonly layer: Layer.Layer<PageEngine, never, HostViews | PortableHost>
}

type Registration = PlatformEngine | PageAdapter

/** The OS supplies storage policy independently of the installed page adapters. */
export const engines = (list: ReadonlyArray<Registration>, keepCookies = true) => {
	return composeEngines(
		list.map((adapter) => ({
			name: adapter.name,
			layer: "layer" in adapter ? adapter.layer : engineOn(adapter),
		})),
		PortableHost.useSync((host) => keepCookies && host.persistent),
	)
}

/**
 * The four services of a portable host (Engine, WindowHost, UiHost and Desktop): the engines it has, each
 * over its own page line (`engines`), and its windows, UI and desktop over its chrome (`ChromeTransport`),
 * with where it keeps things (`PortableHost`).
 */
const portableLayers = (
	list: ReadonlyArray<Registration>,
	desktop: HostDesktop | undefined,
	cookieKey: Layer.Layer<CookieKey> | undefined,
) =>
	Layer.mergeAll(
		engines(list, cookieKey !== undefined),
		portableWindows,
		portableUi,
		portableDesktop(desktop),
	).pipe(
		Layer.provide(
			Layer.mergeAll(
				HostViews.layer,
				SiteZoomStore.layer,
				ProfileStore.layer.pipe(Layer.provide(cookieKey ?? CookieKey.fixed(randomBytes(32)))),
			),
		),
	)

/**
 * A portable host: its chrome, where it keeps things, and the engines it has, in its order. The Rune host
 * gives the engines on its native process's line (`nativeLine`), and the tests give memory engines on a
 * line of the same kind (`memoryNative`).
 */
export const nativeLayers = (options: {
	readonly chrome: ChromeTransportDefinition
	readonly host: PortableHost["Service"]
	readonly engines: ReadonlyArray<Registration>
	readonly desktop?: HostDesktop
	/**
	 * The key profiles' cookie stores on disk are encrypted with (`profile-store.ts`): the login keychain's
	 * in the app. Without one, a key made for the run, which a host that keeps nothing on disk needs.
	 */
	readonly cookieKey?: Layer.Layer<CookieKey>
}) =>
	portableLayers(options.engines, options.desktop, options.cookieKey).pipe(
		Layer.provide(
			Layer.merge(
				Layer.succeed(ChromeTransport, ChromeTransport.of(options.chrome)),
				Layer.succeed(PortableHost, options.host),
			),
		),
	)

/**
 * A portable host on one line (`Transport`) that draws both its chrome and the pages of its one engine, as
 * the memory host and a host under test are. With `persistent`, a profile's persistent session keeps its
 * website data on disk (`EngineHooks.storeIdOf`); otherwise every session's data is in memory, gone when
 * the app quits.
 */
export const portablePlatform = (
	transport: Transport,
	root: string,
	idStep: 1 | -1 = 1,
	persistent = false,
	desktop?: HostDesktop,
	hooks?: EngineHooks,
) =>
	nativeLayers({
		chrome: transport,
		host: { root, persistent, idStep },
		engines: [{ name: transport.name, ...(hooks !== undefined && { hooks }), transport }],
		desktop,
	})
