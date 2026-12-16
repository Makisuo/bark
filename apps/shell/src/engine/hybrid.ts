/**
 * Chromium and WebKit pages in one browser, on a platform that has both (`engines` in
 * `portable/platform.ts`). Each engine is an `Engine` of its own, named here as `ChromiumEngine` or
 * `WebKitEngine`, and the host (windows, UI, desktop) is the one both share. `hybridEngine` composes the
 * two: Chromium is the browser's `Engine`, and WebKit the other engine of `EngineTrial`, so the browser
 * opens each site in the engine its rule says (`site-engines.ts`) and moves a tab between them. It knows
 * nothing of how either engine reaches its pages.
 *
 * Each profile's cookies are Bark's own (`cookie-store.ts`), and both engines' jars are kept copies of
 * them (`cookie-sync.ts`): before a WebKit page goes to a site (each navigation and redirect, which WebKit
 * waits on), before a tab of either engine opens or changes engine, a moment after either engine's cookies
 * may have changed (WebKit says when, for some stores; a page of either engine finished loading), every
 * minute, and as the profile closes.
 */
import {
	type CookieDetails,
	Engine,
	type EngineDefinition,
	type EngineName,
	EngineTrial,
	type Page,
	type Session,
	type SessionHandlers,
	type View,
} from "@bark/engine"
import type { HostFeature } from "@bark/protocol"
import { Context, Effect, Exit, FiberSet, Layer, Stream } from "effect"
import { join } from "node:path"
import { CookieStore } from "./cookie-store.ts"
import { type CookieSync, type Jar, makeCookieSync } from "./cookie-sync.ts"
import { PortableHost } from "./portable/views.ts"
import { hybridExtensions } from "./hybrid-extensions.ts"

/** Chromium's pages, beside WebKit's (`hybridEngine`). */
class ChromiumEngine extends Context.Service<ChromiumEngine, EngineDefinition>()("bark/ChromiumEngine") {}

/** WebKit's pages, beside Chromium's (`hybridEngine`). */
class WebKitEngine extends Context.Service<WebKitEngine, EngineDefinition>()("bark/WebKitEngine") {}

/** Runs both, and fails as the first that failed: data left in one engine would outlive the other's. */
const both = <E>(first: Effect.Effect<void, E>, second: Effect.Effect<void, E>) =>
	Effect.gen(function* () {
		const ran = yield* Effect.exit(first)
		const then = yield* Effect.exit(second)
		return yield* Exit.isFailure(ran) ? ran : then
	})

/** The host of an HTTP or HTTPS address: the only addresses whose cookies the engines share. */
const webHostOf = (url: string) => {
	if (!URL.canParse(url)) return undefined
	const { protocol, hostname } = new URL(url)
	return protocol === "https:" || protocol === "http:" ? hostname : undefined
}

/** How many cookies go to an engine in one request. */
const COOKIES_AT_ONCE = 500

/**
 * A session's cookies as a sync reads and writes them: many in each request, and one at a time after a
 * request the engine refused part of, so the rest still go.
 */
const jarOf = (session: Session): Jar => ({
	read: session.cookies,
	write: (cookies) =>
		Effect.forEach(
			Array.from({ length: Math.ceil(cookies.length / COOKIES_AT_ONCE) }, (_, index) =>
				cookies.slice(index * COOKIES_AT_ONCE, (index + 1) * COOKIES_AT_ONCE),
			),
			(some) =>
				session
					.setCookies(some)
					.pipe(
						Effect.catch(() =>
							Effect.forEach(
								some,
								(cookie) =>
									session
										.setCookie(cookie)
										.pipe(
											Effect.catch((error) =>
												Effect.logDebug(
													"An engine refused a cookie",
													cookie.name,
													error,
												),
											),
										),
								{ concurrency: 8, discard: true },
							),
						),
					),
			{ discard: true },
		),
})

/** How long after a change in either engine's cookies the store takes it, gathering what follows. */
const SETTLE = "1 second"
/** How often the store is synced with both engines anyway: Chromium says nothing of its changes. */
const EVERY = "1 minute"
/** How long a site synced with no change heard since needs no other sync, in milliseconds. */
const RECENTLY = 2000
/** How long the last sync may take as the profile closes. */
const CLOSING = "3 seconds"

/**
 * When a profile's store and jars sync (`CookieSync`), in the session's scope: once as it opens (seeding the
 * store on the first run), a moment after a change, every minute, and as it closes; and for one site before
 * a WebKit page goes to it, unless nothing changed since it last did.
 */
const syncing = Effect.fnUntraced(function* (cookies: CookieSync) {
	const run = yield* FiberSet.makeRuntime()
	const logged = <E>(effect: Effect.Effect<void, E>) =>
		effect.pipe(Effect.catchCause((cause) => Effect.logWarning("Could not sync cookies", cause)))
	/**
	 * Changes heard, and when each site last synced: a site synced a moment ago with no change heard since
	 * (a redirect, a page's next load) needs no other sync before a page goes to it. Only a moment: Chromium
	 * says nothing of a page's script changing its cookies.
	 */
	let changes = 0
	const synced = new Map<string, { readonly changes: number; readonly at: number }>()
	let settling = false
	const changed = () => {
		changes++
		if (settling) return
		settling = true
		run(
			Effect.sleep(SETTLE).pipe(
				Effect.andThen(
					Effect.sync(() => {
						settling = false
					}),
				),
				Effect.andThen(logged(cookies.sync())),
			),
		)
	}
	run(logged(cookies.sync()))
	run(Effect.forever(Effect.sleep(EVERY).pipe(Effect.andThen(logged(cookies.sync())))))
	yield* Effect.addFinalizer(() => logged(cookies.sync().pipe(Effect.timeout(CLOSING), Effect.asVoid)))
	return {
		cookies,
		changed,
		/**
		 * Syncs the URL's site before a page loads it, `last` winning a cookie both engines changed. With
		 * `again`, only when a change was heard since the site last synced: a WebKit page's every navigation
		 * asks, a redirect's too.
		 */
		forSite: (url: string, last: EngineName, again: "Always" | "OnChange") => {
			const host = webHostOf(url)
			if (host === undefined) return Effect.void
			const heard = changes
			const previous = synced.get(host)
			if (again === "OnChange" && previous?.changes === heard && Date.now() - previous.at < RECENTLY)
				return Effect.void
			const started = Date.now()
			return logged(
				cookies.sync({ url, last }).pipe(
					Effect.andThen(
						Effect.sync(() => {
							synced.set(host, { changes: heard, at: started })
						}),
					),
				),
			)
		},
	}
})

type Syncing = Effect.Success<ReturnType<typeof syncing>>

/** What neither engine does: a feature either does is offered, and a tab in the other fails it as any page would. */
const neither = (first: ReadonlyArray<HostFeature>, second: ReadonlyArray<HostFeature>) =>
	first.filter((feature) => second.includes(feature))

/**
 * Chromium as the browser's engine, with WebKit as the trial's other engine. A session is one of each,
 * paired: what concerns a profile's data (clearing it, its certificates) reaches both, and a download the
 * browser starts goes to the engine that has a page of the profile open, Chromium's first.
 */
const hybridEngine = Layer.effectContext(
	Effect.gen(function* () {
		const chromium = yield* ChromiumEngine
		const webKit = yield* WebKitEngine
		const cookieStore = yield* CookieStore
		const host = yield* PortableHost
		const runFork = yield* FiberSet.makeRuntime()
		const sessions = new WeakMap<
			Session,
			{ readonly chromium: Session; readonly webKit: Session; readonly syncing: Syncing }
		>()
		/** Chromium's views, of every session, while they are open. */
		const chromiumViews = new WeakSet<View>()
		const webKitPages = new WeakSet<Page>()
		/** Each paired session's open views in Chromium, for where a download goes, each until it is destroyed. */
		const opened = new WeakMap<Session, Set<View>>()
		const pairOf = (session: Session) => {
			const pair = sessions.get(session)
			// Every session the browser holds came from `createSession` here.
			if (!pair) throw new Error("A session of another engine")
			return pair
		}
		const engine = Engine.of({
			version: `${chromium.version} and ${webKit.version}`,
			runtimeVersions: { ...webKit.runtimeVersions, ...chromium.runtimeVersions },
			// Agent control drives a tab of either engine through its page's own DevTools; the pages it makes
			// for itself (a device's picture, a shot, a script) are Chromium's where it makes them, else WebKit's.
			...((chromium.automation ?? webKit.automation) !== undefined && {
				automation: chromium.automation ?? webKit.automation,
			}),
			capabilities: {
				// The primary engine supplies the profile's extension store.
				extensions: chromium.capabilities.extensions,
				isolatedWorlds: chromium.capabilities.isolatedWorlds && webKit.capabilities.isolatedWorlds,
				pictureInPicture:
					chromium.capabilities.pictureInPicture || webKit.capabilities.pictureInPicture,
				get widevine() {
					return chromium.capabilities.widevine
				},
				// Chromium's pages count what they block; which engine a tab is in says whether it is counted.
				countsBlocked: chromium.capabilities.countsBlocked ?? false,
				unsupported: neither(
					chromium.capabilities.unsupported ?? [],
					webKit.capabilities.unsupported ?? [],
				),
			},
			processesGone: Stream.merge(chromium.processesGone, webKit.processesGone),
			setContentRules: (rules) => {
				chromium.setContentRules?.(rules)
				webKit.setContentRules?.(rules)
			},
			handleCertificates: (handlers) =>
				Effect.all([chromium.handleCertificates(handlers), webKit.handleCertificates(handlers)], {
					discard: true,
				}),
			createSession: (options, handlers) =>
				Effect.gen(function* () {
					const scope = yield* Effect.scope
					// A private profile's, and every one on a host that keeps nothing on disk, is in memory.
					const kept = host.persistent && options.storage === "Persistent"
					const store = yield* cookieStore.open(
						kept ? join(options.profilePath, "cookies.sqlite") : undefined,
					)
					// WebKit's pages wait on the store before each navigation, once there is a store to wait on.
					let sync: Syncing | undefined
					const webHandlers: SessionHandlers = {
						...handlers,
						beforeNavigation: (url) => sync?.forSite(url, "WebKit", "OnChange") ?? Effect.void,
						cookiesChanged: () => sync?.changed(),
					}
					const own = yield* chromium.createSession(options, handlers)
					const web = yield* webKit.createSession(options, webHandlers)
					const syncs = yield* syncing(
						yield* makeCookieSync(store, { Chromium: jarOf(own), WebKit: jarOf(web) }),
					)
					sync = syncs
					/** A cookie the browser sets (an import): the store's newest, and Chromium's at once. */
					const setCookies = (cookies: ReadonlyArray<CookieDetails>) =>
						syncs.cookies
							.put(cookies)
							.pipe(
								Effect.andThen(own.setCookies(cookies)),
								Effect.ensuring(Effect.sync(syncs.changed)),
							)
					/** Clearing a site's data, or all of it: the store's copy goes first, so no sync brings it back. */
					const forgetting = (origin?: string) =>
						syncs.cookies.forget(origin === undefined ? undefined : webHostOf(origin))
					const views = new Set<View>()
					const session: Session = {
						...own,
						extensions: hybridExtensions(own.extensions, web.extensionRuntime, scope, (page) =>
							webKitPages.has(page),
						),
						setCookie: (cookie) => setCookies([cookie]),
						setCookies,
						clearData: (origin) =>
							forgetting(origin).pipe(
								Effect.andThen(both(own.clearData(origin), web.clearData(origin))),
							),
						clearCache: both(own.clearCache, web.clearCache),
						clearSiteData: forgetting().pipe(
							Effect.andThen(both(own.clearSiteData, web.clearSiteData)),
						),
						// A mod's page menu is in each engine's pages.
						...((own.setPageMenu !== undefined || web.setPageMenu !== undefined) && {
							setPageMenu: (menu) => {
								own.setPageMenu?.(menu)
								web.setPageMenu?.(menu)
							},
						}),
						// A page closed a moment ago may not have left `views` yet.
						download: (url) =>
							([...views].some((view) => !view.page.isDestroyed()) ? own : web).download(url),
					}
					sessions.set(session, { chromium: own, webKit: web, syncing: syncs })
					opened.set(session, views)
					return session
				}),
			createPageView: (session) => {
				const pair = pairOf(session)
				const view = chromium.createPageView(pair.chromium)
				chromiumViews.add(view)
				const views = opened.get(session)
				if (views !== undefined) {
					views.add(view)
					// A page's events end once it is destroyed, and the view leaves its session's with them. One
					// that finished loading may have changed Chromium's cookies, which Chromium does not say.
					runFork(
						Stream.runForEach(view.page.events, (event) =>
							Effect.sync(() => {
								if (event._tag === "StoppedLoading") pair.syncing.changed()
							}),
						).pipe(Effect.ensuring(Effect.sync(() => views.delete(view)))),
					)
				}
				return view
			},
		})
		return Context.make(Engine, engine).pipe(
			Context.add(EngineTrial, {
				current: "Hybrid",
				isChromium: (view) => chromiumViews.has(view),
				createWebKit: (session) => {
					const pair = pairOf(session)
					const view = webKit.createPageView(pair.webKit)
					webKitPages.add(view.page)
					// A page that finished loading may have changed WebKit's cookies: WebKit's own word of it
					// (`cookiesChanged`) does not come for every store.
					runFork(
						Stream.runForEach(view.page.events, (event) =>
							Effect.sync(() => {
								if (event._tag === "StoppedLoading") pair.syncing.changed()
							}),
						),
					)
					return view
				},
				syncCookies: (session, url, last) => pairOf(session).syncing.forSite(url, last, "Always"),
			}),
		)
	}),
)

/** The browser's `Engine` and `EngineTrial` of Chromium's (`chromium`) and WebKit's (`webKit`) engines. */
export const hybrid = <E1, R1, E2, R2>(
	chromium: Layer.Layer<Engine, E1, R1>,
	webKit: Layer.Layer<Engine, E2, R2>,
) =>
	hybridEngine.pipe(
		Layer.provide(
			Layer.merge(
				Layer.effect(ChromiumEngine, Engine).pipe(Layer.provide(chromium)),
				Layer.effect(WebKitEngine, Engine).pipe(Layer.provide(webKit)),
			),
		),
	)
