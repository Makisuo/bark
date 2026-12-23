import {
	Engine,
	PageEngine,
	PageEvent,
	SessionFailed,
	type CookieDetails,
	type Download,
	type EngineName,
	type EngineSessionHandlers,
	type Page,
	type SessionHandlers,
	type View,
} from "@bark/engine"
import { ProfileId } from "@bark/protocol"
import { Deferred, Effect, Layer, Option, Stream } from "effect"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, onTestFinished } from "vitest"
import { composeEngines } from "./compose.ts"
import { CookieKey, ProfileStore } from "./profile-store.ts"

// A non-native provider can supply a session without Rune, CDP, an extension
// implementation or even a cookie API. No native transport is constructed here.
const provider = (
	name: string,
	clear: Effect.Effect<void, SessionFailed>,
	/** Hears what the composed session gives the provider's. */
	heard?: (handlers: EngineSessionHandlers) => void,
) => ({
	name,
	layer: Layer.succeed(PageEngine, {
		name,
		version: name,
		runtimeVersions: {},
		processesGone: Stream.empty,
		automation: undefined,
		capabilities: {
			extensions: false,
			isolatedWorlds: false,
			asksToLeave: false,
			downloadsWithoutPage: false,
			pictureInPicture: false,
			widevine: "Unsupported",
			countsBlocked: false,
			unsupported: [],
		},
		handleCertificates: () => Effect.void,
		setContentRules: () => {},
		createPageView: () => {
			throw new Error("No page requested in a session test")
		},
		createSession: ({ profile }, handlers) => {
			heard?.(handlers)
			return Effect.succeed({
				profile,
				ready: Effect.void,
				clearCache: clear,
				clearSiteData: clear,
				clearData: () => clear,
				download: () => {},
				setPageMenu: Option.none(),
			})
		},
	}),
})

it("owns profile data without a native jar and clears all providers even when one fails", () => {
	const cleared: string[] = []
	const adapters = ["Text", "Reader", "Canvas"].map((name) =>
		provider(
			name,
			Effect.sync(() => {
				cleared.push(name)
			}).pipe(
				Effect.andThen(
					name === "Text" ? Effect.fail(new SessionFailed({ cause: "offline" })) : Effect.void,
				),
			),
		),
	)
	const layer = composeEngines(adapters, Effect.succeed(false)).pipe(
		Layer.provide(ProfileStore.layer),
		Layer.provide(CookieKey.fixed(new Uint8Array(32))),
	)
	return Effect.gen(function* () {
		const engine = yield* Engine
		const open = (id: string) =>
			engine.createSession(
				{
					profile: ProfileId.make(id),
					profilePath: "",
					storage: "Memory",
					extensionsPath: undefined,
					borrowedExtensionsPath: undefined,
					preinstall: [],
					// SAFETY: These providers issue no browser requests.
				},
				{} as SessionHandlers,
			)
		const work = yield* open("work")
		const other = yield* open("other")
		const cookie: CookieDetails = {
			url: "https://site.test/",
			name: "SID",
			value: "1",
			path: "/",
			secure: true,
			httpOnly: true,
			sameSite: "lax",
		}
		yield* work.setCookie(cookie)
		expect(yield* work.cookiesFor(cookie.url)).toEqual([cookie])
		expect(yield* other.cookies).toEqual([])
		yield* work.setCookie({ ...cookie, expirationDate: 1 })
		expect(yield* work.cookies).toEqual([])
		yield* work.setCookie(cookie)
		expect(yield* Effect.isFailure(work.clearSiteData)).toBe(true)
		expect(cleared).toEqual(["Text", "Reader", "Canvas"])
		expect(yield* work.cookies).toEqual([])
	}).pipe(Effect.scoped, Effect.provide(layer), Effect.runPromise)
})

it("hands the Web Store's installer to the profile's catalog, and every other download to its owner", () => {
	const onePassword = "aeblfdkhhhdcdjpifhhbdiojplfjncoa"
	const installer =
		"https://clients2.google.com/service/update2/crx?response=redirect" +
		`&x=${encodeURIComponent(`id=${onePassword}&installsource=ondemand&uc`)}`
	const given: Array<EngineSessionHandlers> = []
	const downloaded: Array<string> = []
	const requested: Array<string> = []
	const cancelled: Array<string> = []
	const download = (url: string, originalUrl: string, page: string, installer: boolean): Download =>
		// SAFETY: composeEngines reads only these of a download, and cancels it.
		({
			url,
			originalUrl,
			installer,
			page: { url: () => page, isDestroyed: () => false },
			cancel: () => void cancelled.push(url),
		}) as unknown as Download
	const layer = composeEngines(
		[provider("Text", Effect.void, (handlers) => given.push(handlers))],
		Effect.succeed(false),
	).pipe(Layer.provide(ProfileStore.layer), Layer.provide(CookieKey.fixed(new Uint8Array(32))))
	return Effect.gen(function* () {
		const engine = yield* Engine
		yield* engine.createSession(
			{
				profile: ProfileId.make("work"),
				profilePath: "",
				storage: "Memory",
				extensionsPath: undefined,
				borrowedExtensionsPath: undefined,
				preinstall: [],
			},
			// SAFETY: a session without extensions asks nothing else of its handlers here.
			{
				download: (item: Download) => void downloaded.push(item.url),
				extensions: { requestInstall: (id: string) => void requested.push(id) },
			} as unknown as SessionHandlers,
		)
		const [handlers] = given
		const blob = "https://clients2.googleusercontent.com/crx/blobs/AQ/1password.crx"
		const storePage = `https://chromewebstore.google.com/detail/1password/${onePassword}`
		const notes = "https://files.example/notes.txt"
		handlers!.download(download(blob, installer, storePage, true))
		// A page asked for this one, whatever its tab shows by now.
		handlers!.download(download(blob, installer, storePage, false))
		handlers!.download(download(notes, notes, "", false))
		expect(requested).toEqual([onePassword])
		expect(cancelled).toEqual([blob])
		expect(downloaded).toEqual([blob, notes])
	}).pipe(Effect.scoped, Effect.provide(layer), Effect.runPromise)
})

const persistentOptions = (dir: string) => ({
	profile: ProfileId.make("default"),
	profilePath: dir,
	storage: "Persistent" as const,
	extensionsPath: undefined,
	borrowedExtensionsPath: undefined,
	preinstall: [],
})

const jarProvider = (
	name: EngineName,
	options: {
		readonly jar?: Map<string, CookieDetails>
		readonly onRead?: () => void
		readonly failClear?: () => boolean
		readonly onClear?: (origin?: string) => void
		readonly local?: Map<string, string>
		readonly onLocalSync?: () => void
		readonly onLocalApply?: () => void
		readonly pageEvents?: Stream.Stream<PageEvent>
	} = {},
) => {
	const jar = options.jar
	const live = (c: CookieDetails) => c.expirationDate === undefined || c.expirationDate > Date.now() / 1000
	const keyOf = (c: CookieDetails) => `${c.domain ?? new URL(c.url).hostname}\0${c.path}\0${c.name}`
	return {
		name,
		layer: Layer.succeed(PageEngine, {
			name,
			version: name,
			runtimeVersions: {},
			processesGone: Stream.empty,
			automation: undefined,
			capabilities: {
				extensions: false,
				isolatedWorlds: false,
				asksToLeave: false,
				downloadsWithoutPage: false,
				pictureInPicture: false,
				widevine: "Unsupported",
				countsBlocked: false,
				unsupported: [],
			},
			handleCertificates: () => Effect.void,
			setContentRules: () => {},
			createPageView: () => {
				// SAFETY: Only the fields inspected by composeEngines and localStorage sync are exercised.
				const page = {
					url: () => "https://site.test/",
					isDestroyed: () => false,
					events: options.pageEvents ?? Stream.empty,
				} as unknown as Page
				// SAFETY: composeEngines only reads view.page.
				return { page } as unknown as View
			},
			createSession: ({ profile }) => {
				const runClear = (origin?: string) =>
					Effect.suspend(() => {
						if (options.failClear?.()) return Effect.fail(new SessionFailed({ cause: "offline" }))
						options.onClear?.(origin)
						jar?.clear()
						return Effect.void
					})
				return Effect.succeed({
					profile,
					ready: Effect.void,
					clearCache: Effect.void,
					clearSiteData: runClear(),
					clearData: (origin) => runClear(origin),
					download: () => {},
					setPageMenu: Option.none(),
					...(jar && {
						cookieJar: {
							read: Effect.sync(() => {
								options.onRead?.()
								return [...jar.values()]
							}),
							write: (cookies) =>
								Effect.sync(() => {
									for (const c of cookies) {
										if (!live(c)) jar.delete(keyOf(c))
										else jar.set(keyOf(c), c)
									}
								}),
						},
					}),
					...(options.local && {
						localStorage: {
							read: () =>
								Effect.sync(() => {
									options.onLocalSync?.()
									return [...options.local!.entries()]
								}),
							apply: (_page, _origin, edits) =>
								Effect.sync(() => {
									const applied = new Set<string>()
									for (const [k, expected, desired] of edits) {
										if ((options.local!.get(k) ?? null) !== expected) continue
										if (desired === null) options.local!.delete(k)
										else options.local!.set(k, desired)
										applied.add(k)
									}
									options.onLocalApply?.()
									return applied
								}),
						},
					}),
				})
			},
		}),
	}
}

it("skips cookie polling on a fresh single-engine jar, filters reads with keeps, and replays failed clears on restart", () => {
	const dir = mkdtempSync(join(tmpdir(), "bark-single-engine-"))
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
	const key = new Uint8Array(32).fill(2)
	const jar = new Map<string, CookieDetails>()
	let reads = 0
	let failClear = true
	const clears: Array<string | undefined> = []

	const open = () =>
		composeEngines(
			[
				jarProvider("Chromium", {
					jar,
					onRead: () => {
						reads++
					},
					failClear: () => failClear,
					onClear: (origin) => clears.push(origin),
				}),
			],
			Effect.succeed(true),
		).pipe(Layer.provide(ProfileStore.layer), Layer.provide(CookieKey.fixed(key)))

	const good: CookieDetails = {
		url: "https://site.test/",
		name: "SID",
		value: "1",
		path: "/",
		secure: true,
		httpOnly: true,
		sameSite: "lax",
	}
	const partitioned: CookieDetails = { ...good, name: "PART", partitioned: true }
	const expired: CookieDetails = { ...good, name: "OLD", expirationDate: 1 }
	const nonWeb: CookieDetails = { ...good, url: "file:///tmp/x", name: "FILE" }

	return Effect.runPromise(
		Effect.gen(function* () {
			// Run 1: single-engine fast path avoids unsolicited reads, filters jar reads, and persists failed clear.
			yield* Effect.gen(function* () {
				const engine = yield* Engine
				expect(engine.routes).toBeUndefined()
				// SAFETY: Test issues no browser callbacks.
				const session = yield* engine.createSession(persistentOptions(dir), {} as SessionHandlers)
				expect(reads).toBe(0)
				expect(existsSync(join(dir, "cookies.sqlite"))).toBe(true)

				jar.set("good", good)
				jar.set("part", partitioned)
				jar.set("old", expired)
				jar.set("file", nonWeb)
				expect(yield* session.cookies).toEqual([good])
				expect(yield* session.cookiesFor("https://site.test/")).toEqual([good])
				expect(reads).toBe(2)

				// Failed clearData stays queued durably in cookies.sqlite.
				expect(yield* Effect.isFailure(session.clearData("https://site.test/"))).toBe(true)
			}).pipe(Effect.scoped, Effect.provide(open()))
			// Closing single-engine session did not trigger a shutdown sync read.
			expect(reads).toBe(2)

			// Run 2: restart replays the persisted clear once the engine succeeds.
			failClear = false
			yield* Effect.gen(function* () {
				const engine = yield* Engine
				// SAFETY: Test issues no browser callbacks.
				yield* engine.createSession(persistentOptions(dir), {} as SessionHandlers)
				expect(clears).toEqual(["https://site.test"])
				expect(jar.size).toBe(0)
				expect(reads).toBe(2)
			}).pipe(Effect.scoped, Effect.provide(open()))
		}),
	)
})

it("persists cookies across restart for a single-engine provider without a native jar", () => {
	const dir = mkdtempSync(join(tmpdir(), "bark-jarless-single-"))
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
	const key = new Uint8Array(32).fill(6)
	const open = () =>
		composeEngines([jarProvider("Text")], Effect.succeed(true)).pipe(
			Layer.provide(ProfileStore.layer),
			Layer.provide(CookieKey.fixed(key)),
		)
	const cookie: CookieDetails = {
		url: "https://site.test/",
		name: "SID",
		value: "persisted",
		path: "/",
		secure: true,
		httpOnly: true,
		sameSite: "lax",
		expirationDate: 2_500_000_000,
	}
	return Effect.runPromise(
		Effect.gen(function* () {
			yield* Effect.gen(function* () {
				const engine = yield* Engine
				// SAFETY: Test issues no browser callbacks.
				const session = yield* engine.createSession(persistentOptions(dir), {} as SessionHandlers)
				yield* session.setCookie(cookie)
			}).pipe(Effect.scoped, Effect.provide(open()))

			yield* Effect.gen(function* () {
				const engine = yield* Engine
				// SAFETY: Test issues no browser callbacks.
				const session = yield* engine.createSession(persistentOptions(dir), {} as SessionHandlers)
				expect(yield* session.cookiesFor("https://site.test/")).toEqual([cookie])
			}).pipe(Effect.scoped, Effect.provide(open()))
		}),
	)
})

it("preserves cookie reconciliation and mirrored localStorage across persistent single -> dual -> single transitions", () => {
	const dir = mkdtempSync(join(tmpdir(), "bark-transition-"))
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
	const key = new Uint8Array(32).fill(8)
	const chromeJar = new Map<string, CookieDetails>()
	const webKitJar = new Map<string, CookieDetails>()
	const chromeLocal = new Map<string, string>()
	const webKitLocal = new Map<string, string>([["auth", "from-webkit"]])
	const sid: CookieDetails = {
		url: "https://site.test/",
		name: "SID",
		value: "1",
		path: "/",
		secure: true,
		httpOnly: true,
		sameSite: "lax",
		expirationDate: 2_500_000_000,
	}

	const openSingle = (pageEvents: Stream.Stream<PageEvent>, onLocalApply?: () => void) =>
		composeEngines(
			[jarProvider("Chromium", { jar: chromeJar, local: chromeLocal, pageEvents, onLocalApply })],
			Effect.succeed(true),
		).pipe(Layer.provide(ProfileStore.layer), Layer.provide(CookieKey.fixed(key)))

	const openDual = (webKitEvents: Stream.Stream<PageEvent>, onWebKitLocal?: () => void) =>
		composeEngines(
			[
				jarProvider("Chromium", { jar: chromeJar, local: chromeLocal }),
				jarProvider("WebKit", {
					jar: webKitJar,
					local: webKitLocal,
					pageEvents: webKitEvents,
					onLocalSync: onWebKitLocal,
				}),
			],
			Effect.succeed(true),
		).pipe(Layer.provide(ProfileStore.layer), Layer.provide(CookieKey.fixed(key)))

	return Effect.runPromise(
		Effect.gen(function* () {
			// Phase 1: Fresh single-engine profile sets a cookie.
			yield* Effect.gen(function* () {
				const engine = yield* Engine
				// SAFETY: Test issues no browser callbacks.
				const session = yield* engine.createSession(persistentOptions(dir), {} as SessionHandlers)
				yield* session.setCookie(sid)
			}).pipe(Effect.scoped, Effect.provide(openSingle(Stream.empty)))

			// Phase 2: Profile opens in dual-engine mode; WebKit receives SID and mirrors localStorage.
			const webKitRead = Deferred.makeUnsafe<void>()
			yield* Effect.gen(function* () {
				const engine = yield* Engine
				// SAFETY: Test issues no browser callbacks.
				const session = yield* engine.createSession(persistentOptions(dir), {} as SessionHandlers)
				expect((yield* session.cookies).map((c) => c.name)).toEqual(["SID"])
				expect([...webKitJar.values()].map((c) => c.name)).toEqual(["SID"])
				engine.routes!.createView(session, "WebKit")
				yield* Deferred.await(webKitRead)
				// Allow the synchronous DB mirror write after read to commit before closing scope.
				yield* Effect.yieldNow
				yield* Effect.yieldNow
			}).pipe(
				Effect.scoped,
				Effect.provide(
					openDual(Stream.make(PageEvent.StoppedLoading()), () => {
						Deferred.doneUnsafe(webKitRead, Effect.void)
					}),
				),
			)

			// Phase 3: Reopen in single-engine mode; existing mirror reconciles localStorage on StoppedLoading,
			// and deleting SID in Chromium records a tombstone in cookies.sqlite.
			const chromeApplied = Deferred.makeUnsafe<void>()
			yield* Effect.gen(function* () {
				const engine = yield* Engine
				expect(engine.routes).toBeUndefined()
				// SAFETY: Test issues no browser callbacks.
				const session = yield* engine.createSession(persistentOptions(dir), {} as SessionHandlers)
				engine.createPageView(session)
				yield* Deferred.await(chromeApplied)
				expect(chromeLocal.get("auth")).toBe("from-webkit")
				chromeJar.clear()
				expect(yield* session.cookies).toEqual([])
			}).pipe(
				Effect.scoped,
				Effect.provide(
					openSingle(Stream.make(PageEvent.StoppedLoading()), () => {
						Deferred.doneUnsafe(chromeApplied, Effect.void)
					}),
				),
			)

			// Phase 4: Reopen in dual-engine mode; the tombstone recorded during Phase 3 removes SID from WebKit.
			yield* Effect.gen(function* () {
				const engine = yield* Engine
				// SAFETY: Test issues no browser callbacks.
				const session = yield* engine.createSession(persistentOptions(dir), {} as SessionHandlers)
				expect(yield* session.cookies).toEqual([])
				expect([...webKitJar.values()]).toEqual([])
			}).pipe(Effect.scoped, Effect.provide(openDual(Stream.empty)))
		}),
	)
})
