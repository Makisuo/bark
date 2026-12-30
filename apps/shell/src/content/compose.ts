/** Compose independent Engine layers into the browser's profile and page services.
 * The first adapter is the default. No adapter receives another adapter's session.
 */
import {
	Engine,
	PageEngine,
	type EngineSession,
	EngineName,
	engineTag,
	type Page,
	type Session,
	type View,
} from "@bark/engine"
import { Context, Effect, FiberSet, Layer, Option, Schema, Stream } from "effect"
import { join } from "node:path"
import { ProfileStore } from "./profile-store.ts"
import { profileSiteData } from "./site-data.ts"
import { webStoreInstallOf } from "./extension-packages.ts"
import { profileCookies } from "./profile-cookies.ts"
import { profileExtensions } from "./profile-extensions.ts"

type Member = { readonly session: EngineSession; readonly views: Set<View> }
type Profile = {
	readonly run: (effect: Effect.Effect<void>) => void
	readonly members: ReadonlyMap<EngineName, Member>
	readonly sites: ReturnType<typeof profileSiteData>
	readonly sync: Effect.Success<ReturnType<typeof profileCookies>>
	readonly replicate: boolean
}

const get = <A>(map: ReadonlyMap<EngineName, A>, name: EngineName) => {
	const value = map.get(name)
	if (!value) throw new Error("Unknown engine " + name)
	return value
}

export const composeEngines = <E, R, P>(
	adapters: ReadonlyArray<{ readonly name: EngineName; readonly layer: Layer.Layer<PageEngine, E, R> }>,
	persistence: Effect.Effect<boolean, never, P>,
) => {
	const [first, ...others] = adapters
	if (!first) throw new Error("Bark needs at least one page engine")
	const tags = new Set<string>()
	for (const { name } of adapters) {
		if (!Schema.is(EngineName)(name) || tags.has(engineTag(name)))
			throw new Error("Invalid or duplicate engine " + name)
		tags.add(engineTag(name))
	}
	const names = [first.name, ...others.map((adapter) => adapter.name)] as const
	return Layer.effect(
		Engine,
		Effect.gen(function* () {
			const persistent = yield* persistence
			const profileStore = yield* ProfileStore
			const engines = new Map(
				yield* Effect.forEach(adapters, ({ name, layer }) =>
					Effect.gen(function* () {
						const engine = Context.get(yield* Layer.build(layer), PageEngine)
						if (engine.name !== name) throw new Error("Engine registration mismatch for " + name)
						return [name, engine] as const
					}),
				),
			)
			const primary = get(engines, first.name)
			const all = [...engines.values()]
			const extensionEngine = all.find((engine) => engine.capabilities.extensions) ?? primary
			const profiles = new WeakMap<Session, Profile>()
			const owners = new WeakMap<Page, EngineName>()
			const profileOf = (session: Session) => {
				const profile = profiles.get(session)
				if (!profile) throw new Error("Session belongs to another browser")
				return profile
			}
			const createView = (session: Session, name: EngineName) => {
				const { members, sync, sites, run, replicate } = profileOf(session)
				const member = get(members, name)
				const view = get(engines, name).createPageView(member.session)
				owners.set(view.page, name)
				member.views.add(view)
				run(
					Stream.runForEach(view.page.events, (event) =>
						event._tag === "StoppedLoading"
							? (replicate ? Effect.sync(sync.changed) : Effect.void).pipe(
									Effect.andThen(sites.sync(name, view.page)),
								)
							: Effect.void,
					).pipe(Effect.ensuring(Effect.sync(() => member.views.delete(view)))),
				)
				return view
			}
			const provider = all.find((engine) => engine.automation)
			const automation = provider?.automation
			return Engine.of({
				name: first.name,
				...(others.length && {
					routes: {
						names,
						extensionEngine: extensionEngine.name,
						createView,
						owner: (view) => owners.get(view.page) ?? first.name,
						capabilities: (name) => get(engines, name).capabilities,
						captureStorage: (session, page, url, target) => {
							const profile = profileOf(session)
							const name = owners.get(page)
							if (!name) return undefined
							const source = get(profile.members, name).session
							if (!source.localStorage && !source.sessionStorage && !source.inspectStorage)
								return undefined
							const sites = profile.sites
							const started = sites.storage.currentGeneration()
							const captured = sites.storage
								.captureEntries(name, page, url, target, started)
								.pipe(
									Effect.timeoutOption("350 millis"),
									Effect.map(
										Option.getOrElse(
											() => [] as ReadonlyArray<readonly [string, string]>,
										),
									),
								)
							return Effect.all(
								[captured, sites.sync(name, page).pipe(Effect.timeoutOption("350 millis"))],
								{ concurrency: 2 },
							).pipe(
								Effect.map(([entries]) =>
									sites.storage.transfer(
										target,
										url,
										entries,
										sites.pendingLocal(target, url),
										started,
									),
								),
							)
						},
						prepareStorage: (session, page, url, target) =>
							profileOf(session).sites.prepareLocal(target, page, url),
						syncCookies: (session, url, last) =>
							profileOf(session).sync.forSite(url, last, "Always"),
					},
				}),
				version: all.map((engine) => engine.version).join(" and "),
				runtimeVersions: all.reduceRight(
					(versions, engine) => ({ ...versions, ...engine.runtimeVersions }),
					{},
				),
				automation: provider &&
					automation && {
						...automation,
						createOffscreenPage: (session, size) =>
							automation.createOffscreenPage(
								get(profileOf(session).members, provider.name).session,
								size,
							),
					},
				capabilities: {
					...primary.capabilities,
					extensions: extensionEngine.capabilities.extensions,
					get widevine() {
						const states = all.map((engine) => engine.capabilities.widevine)
						return states.includes("Ready")
							? "Ready"
							: states.includes("Pending")
								? "Pending"
								: "Unsupported"
					},
					isolatedWorlds: all.every((engine) => engine.capabilities.isolatedWorlds),
					pictureInPicture: all.some((engine) => engine.capabilities.pictureInPicture),
					unsupported: primary.capabilities.unsupported.filter((feature) =>
						all.every((engine) => engine.capabilities.unsupported.includes(feature)),
					),
				},
				processesGone: !others.length
					? primary.processesGone
					: Stream.mergeAll(
							all.map((engine) => engine.processesGone),
							{ concurrency: "unbounded" },
						),
				setContentRules: (rules) => {
					for (const engine of all) engine.setContentRules(rules)
				},
				handleCertificates: (handlers) =>
					Effect.forEach(all, (engine) => engine.handleCertificates(handlers), { discard: true }),
				createPageView: (session) => createView(session, first.name),
				createSession: (options, handlers) =>
					Effect.gen(function* () {
						const scope = yield* Effect.scope
						const store = yield* profileStore.open(
							persistent && options.storage === "Persistent"
								? join(options.profilePath, "cookies.sqlite")
								: undefined,
						)
						const members = new Map<EngineName, Member>()
						let active: Profile["sync"] | undefined
						for (const [name, engine] of engines) {
							const session = yield* engine.createSession(options, {
								...handlers,
								// The Web Store's button installs through the profile's catalog, which this layer
								// owns, never as a download. Only Chromium's pages have the button; any engine's
								// download is asked, as the answer depends on nothing of the engine's.
								download: (item) => {
									const extension = webStoreInstallOf(item)
									if (extension === undefined) return handlers.download(item)
									// Unplaced, it would be cancelled anyway: this says so for every engine.
									item.cancel()
									handlers.extensions.requestInstall(extension)
								},
								extensions: {
									...handlers.extensions,
									createTab: (url, active) =>
										handlers.extensions.createTab(url, active, name),
									createWindow: (urls) => handlers.extensions.createWindow(urls, name),
								},
								beforeNavigation: (url) =>
									active?.forSite(url, name, "OnChange") ?? Effect.void,
								cookiesChanged: () => active?.changed(),
							})
							const runtime = session.extensionRuntime
							if (runtime) yield* Effect.addFinalizer(() => Effect.sync(runtime.retire))
							members.set(name, { session, views: new Set() })
						}
						const sessions = new Map([...members].map(([name, member]) => [name, member.session]))
						const sites = profileSiteData(store.sites, sessions, handlers.storageChanged)
						yield* sites.restore
						// Single-engine profiles with a native jar skip dual-engine cookie polling/sync
						// while keeping the durable profile store for pending clears, inventory, and jarless adapters.
						const replicate =
							others.length > 0 ||
							sites.hasMultipleEngines() ||
							store.cookies.records().size > 0
						const sync = yield* profileCookies(
							store.cookies,
							sessions,
							sites.canReadCookies,
							replicate,
						)
						active = sync
						const own = get(sessions, first.name)
						const menus = [...sessions.values()].flatMap((s) =>
							Option.isSome(s.setPageMenu) ? [s.setPageMenu.value] : [],
						)
						const run = yield* FiberSet.makeRuntime()
						run(sites.storage.refresh)
						const extensions = profileExtensions(
							options,
							handlers,
							sessions,
							scope,
							run,
							(page) => owners.get(page) ?? first.name,
						)
						run(extensions.updates)
						const session: Session = {
							profile: options.profile,
							ready: Effect.forEach([...sessions.values()], (s) => s.ready, {
								discard: true,
							}).pipe(Effect.andThen(extensions.ready)),
							extensions: extensions.extensions,
							...sync.session,
							websiteStorage: {
								...sites.storage.service,
								refresh: Effect.suspend(() =>
									Effect.forEach(
										[...members].flatMap(([name, member]) =>
											[...member.views].map(({ page }) => ({ name, page })),
										),
										({ name, page }) =>
											sites.storage
												.inspect(name, page)
												.pipe(
													Effect.andThen(sites.storage.inspectFrames(name, page)),
												),
										{ concurrency: 4, discard: true },
									),
								).pipe(Effect.andThen(sites.storage.refresh)),
							},
							clearData: (origin) => sync.clear(origin, sites.clearData(origin)),
							clearCache: sites.clearCache,
							clearSiteData: sync.clear(undefined, sites.clearSiteData),
							setPageMenu: menus.length
								? Option.some((menu) => {
										for (const set of menus) set(menu)
									})
								: Option.none(),
							setNotificationSites: (allowed) => {
								for (const each of sessions.values()) each.setNotificationSites?.(allowed)
							},
							download: (url) => {
								const target = [...members].find(
									([name, member]) =>
										get(engines, name).capabilities.downloadsWithoutPage ||
										[...member.views].some((view) => !view.page.isDestroyed()),
								)
								const downloader = target?.[1].session ?? own
								downloader.download(url)
							},
						}
						profiles.set(session, { members, sync, sites, run, replicate })
						return session
					}),
			})
		}),
	)
}
