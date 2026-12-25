import * as NodeServices from "@effect/platform-node/NodeServices"
import { BlockingLists } from "../../blocking/content-blocking.ts"
import { type Duration, Effect, FileSystem, Layer } from "effect"
import { Engine, type EngineName, EngineHandoff } from "@bark/engine"
import { Desktop } from "@bark/engine/desktop"
import type { History } from "@bark/protocol"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { savedHistory, savedTabs } from "../../saved.ts"
import { savedSiteEngines } from "../../site-engines.ts"
import { Storage, isInside } from "../../storage.ts"
import { emptyImports } from "../trial/empty-imports.ts"
import { CommandLineTool } from "../../cli-install.ts"
import { GitHub } from "../../github.ts"
import { SearchSuggest } from "../../search-suggest.ts"
import { Feedback } from "../../feedback.ts"
import { Haptics } from "../../haptics.ts"
import { ElectronSignIns } from "../../electron-sign-ins.ts"
import { Browser } from "../../browser.ts"
import { developmentBrowser } from "../../runtime.ts"
import { memoryEngine } from "./memory.ts"
import { memoryNative } from "./memory-native.ts"
import { nativeLayers, portablePlatform } from "./platform.ts"
import { chromium as chromiumEngine } from "../chromium/engine.ts"
import type { NativeEngine } from "./native.ts"
import type { Transport } from "./transport.ts"

/**
 * A fresh overlay for profile documents in a single browser session. Read seeded files
 * from the temporary directory and keep subsequent saves in memory. Downloads, snapshots
 * and other file operations still use the real filesystem.
 */
export const volatileProfiles = Layer.effect(
	Storage,
	Storage.useSync((disk) => {
		const documents = new Map<string, string>()
		const sealed = new Set<string>()
		const saveNow = (path: string, text: string) => {
			for (const dir of sealed) if (isInside(path, dir)) return false
			documents.set(path, text)
			return true
		}
		const forget = (dir: string) => {
			for (const path of documents.keys()) if (isInside(path, dir)) documents.delete(path)
		}
		return Storage.of({
			...disk,
			load: (path, readable) =>
				Effect.suspend(() => {
					const text = documents.get(path)
					return text === undefined && existsSync(path)
						? disk.load(path, readable)
						: Effect.succeed(text)
				}),
			saveNow,
			save: (path, text) => Effect.sync(() => saveNow(path, text)),
			read: (path) =>
				Effect.suspend(() =>
					documents.has(path) ? Effect.succeed(documents.get(path)) : disk.read(path),
				),
			seal: (dir) => {
				sealed.add(dir)
				disk.seal(dir)
			},
			remove: (path) =>
				Effect.sync(() => documents.delete(path)).pipe(Effect.andThen(disk.remove(path))),
			removeDirectory: (dir) =>
				Effect.sync(() => forget(dir)).pipe(Effect.andThen(disk.removeDirectory(dir))),
		})
	}),
).pipe(Layer.provide(Storage.layer))

/**
 * The platform's engine, with each session's `ready` run through `around`, for a test that slows or counts a
 * profile's look for its extensions, which reads the real disk without `Storage`.
 */
export const readyThrough = (around: (ready: Effect.Effect<void>) => Effect.Effect<void>) =>
	Layer.effect(
		Engine,
		Engine.useSync((engine) =>
			Engine.of({
				...engine,
				createSession: (options, handlers) =>
					engine.createSession(options, handlers).pipe(
						// The engine knows its sessions by identity, so this one is changed, not copied.
						Effect.map((session) => Object.assign(session, { ready: around(session.ready) })),
					),
			}),
		),
	)

/** Keep local profiles, credentials and OS integrations out of portable tests. */
export const memoryBrowser = (
	services?: Parameters<typeof developmentBrowser>[1],
	/** Where a test hands the browser links from other apps (`linkInbox`); none arrive otherwise. */
	links?: Parameters<typeof developmentBrowser>[2],
	/** How updates go; none are found otherwise (`Updater.development`). */
	updater?: Parameters<typeof developmentBrowser>[3],
) =>
	developmentBrowser(
		"about:blank",
		{
			...emptyImports,
			gitHub: Layer.succeed(GitHub, {
				pullRequests: Effect.succeed([]),
				lookAgain: Effect.succeed(false),
			}),
			commandLineTool: Layer.succeed(CommandLineTool, {
				install: () => Effect.die(new Error("Provide a test CLI installer")),
			}),
			haptics: Layer.succeed(Haptics, { play: () => {} }),
			// No test reaches a search engine: one that wants suggestions gives its own table.
			searchSuggest: SearchSuggest.answering({}),
			blockingLists: BlockingLists.offline,
			electronSignIns: Layer.succeed(ElectronSignIns, { migrate: () => Effect.succeed([]) }),
			feedback: Layer.succeed(Feedback, {
				send: () => Effect.die(new Error("Provide a test feedback transport")),
			}),
			...services,
		},
		links,
		updater,
	)

type BrowserCheck<E> = (
	browser: Browser["Service"],
	memory: ReturnType<typeof memoryEngine>,
	engine: Engine["Service"],
	root: string,
	desktop: Desktop["Service"],
	chromium: ReturnType<typeof memoryEngine>,
	pages: ReadonlyMap<EngineName, ReturnType<typeof memoryEngine>>,
) => Effect.Effect<void, E, Browser | Desktop | Engine | FileSystem.FileSystem | Storage>

/**
 * Each contract gets fresh stores and pages. Close the engines before removing the profile.
 *
 * `memory` is the host's: its windows and its UI, and the pages of its one engine. With `engines`, the
 * platform has those engines in that order, made as the Rune host makes them (`nativeLayers`), each on a
 * channel of one native line with one table of serials (`memoryNative`): Chromium's pages on `chromium`,
 * through Chromium's own adapter, and WebKit's on `memory`, as one native process draws both its windows
 * and WebKit's pages. Otherwise `chromium` carries nothing.
 */
export const withBrowser = <E>(
	check: BrowserCheck<E>,
	options: {
		/** Rebuild the engine and browser over the same files after the first scope closes. */
		afterRestart?: BrowserCheck<E>
		pins?: number
		history?: History
		firstRun?: boolean
		/** The engines the platform has, the browser's first: in registration order. */
		engines?: readonly [EngineName, ...Array<EngineName>]
		/** The engine each site's rule names, as the person chose it (`site-engines.json`). */
		siteEngines?: Readonly<Record<string, EngineName>>
		/** A trial window of WebKit whose other engine `open`s a page. */
		trial?: (url: string) => void
		runtime?: ReturnType<typeof developmentBrowser>
		/** What the host's desktop does in place of the portable one's stand-ins, and what else it lacks. */
		desktop?: Parameters<typeof portablePlatform>[4]
		/** What the host's pages do of what the platform otherwise lacks (`Transport.features`). */
		features?: Transport["features"]
		/** What WebKit's pages do, with `engines`, where not what the host's do (`webKitFeatures`). */
		webKitFeatures?: Transport["features"]
		uiDevTools?: boolean
		/** How long the whole check may take: a flow that renders captures between its steps takes longer. */
		timeout?: Duration.Input
		/** Called with each run's engines before the browser starts over them, to hear or say what it does as it starts. */
		beforeStart?: (
			memory: ReturnType<typeof memoryEngine>,
			chromium: ReturnType<typeof memoryEngine>,
		) => void
		/** Files in the profile's folder before the browser starts, by name, as an earlier launch left them. */
		files?: Readonly<Record<string, string>>
	} = {},
) =>
	Effect.gen(function* () {
		const { pins, trial, runtime = memoryBrowser() } = options
		const fs = yield* FileSystem.FileSystem
		const root = yield* fs.makeTempDirectoryScoped({ prefix: "bark-contract-" })
		if (!options.firstRun)
			yield* fs.writeFileString(join(root, "intro.json"), JSON.stringify({ played: true }))
		for (const [name, text] of Object.entries(options.files ?? {}))
			yield* fs.writeFileString(join(root, name), text)
		if (options.siteEngines)
			yield* fs.writeFileString(
				join(root, savedSiteEngines.name),
				savedSiteEngines.write({
					choices: new Map(Object.entries(options.siteEngines)),
					asked: new Set(),
				}),
			)
		if (options.history)
			yield* fs.writeFileString(join(root, savedHistory.name), savedHistory.write(options.history))
		if (pins)
			yield* fs.writeFileString(
				join(root, savedTabs.name),
				savedTabs.write(
					Array.from({ length: pins }, (_, i) => ({
						zone: "Pinned",
						url: "https://example.org/" + i,
						title: "Example " + i,
						favicon: null,
					})),
				),
			)
		for (const run of [check, options.afterRestart]) {
			if (!run) continue
			const memory = memoryEngine()
			const chromium = memoryEngine()
			options.beforeStart?.(memory, chromium)
			const host = { ...memory.transport, features: options.features, uiDevTools: options.uiDevTools }
			/** WebKit's adapter on the memory host: what its pages do is what the host's do. */
			const webKitEngine: NativeEngine<"WebKit"> = {
				name: "WebKit",
				downloadsWithoutPage: true,
				isolatedWorlds: host.isolatedWorlds,
				features: options.webKitFeatures ?? host.features,
			}
			const adapters = (options.engines ?? []).map((name) =>
				name === "Chromium"
					? {
							engine: {
								...chromiumEngine,
								asksToLeave: (options.desktop?.platform ?? process.platform) === "darwin",
							},
							pages: chromium,
						}
					: {
							engine: { ...webKitEngine, name },
							pages: name === "WebKit" ? memory : memoryEngine(),
						},
			)
			const line = options.engines && memoryNative(memory, adapters)
			const platform = line
				? nativeLayers({
						chrome: host,
						host: { root, persistent: false, idStep: 1 },
						engines: adapters.map(({ engine }) => line.pages(engine, root)),
						desktop: options.desktop,
					})
				: portablePlatform(host, root, 1, false, options.desktop)
			const browserLayer = runtime.pipe(
				Layer.provideMerge(platform),
				// A trial window of WebKit, whose other engine is another app.
				Layer.provideMerge(
					trial ? Layer.succeed(EngineHandoff, { current: "WebKit", open: trial }) : Layer.empty,
				),
			)
			yield* Effect.gen(function* () {
				const browser = yield* Browser
				const desktop = yield* Desktop
				yield* run(
					browser,
					memory,
					yield* Engine,
					root,
					desktop,
					chromium,
					new Map(adapters.map((a) => [a.engine.name, a.pages])),
				)
				if (run === check && options.afterRestart) {
					desktop.quit()
					yield* desktop.quitGone
				}
			}).pipe(Effect.provide(browserLayer))
			line?.close()
			for (const each of new Set([memory, chromium, ...adapters.map((a) => a.pages)]))
				if (each.live.size || each.subscriberCount())
					return yield* Effect.die(
						new Error(
							`After shutdown: ${each.live.size} pages and ${each.subscriberCount()} listeners still live`,
						),
					)
		}
	}).pipe(
		Effect.scoped,
		Effect.provide(NodeServices.layer),
		// A Rune flow that captures its frames (`BARK_RUNE_CAPTURE`) renders each one natively as it goes.
		Effect.timeout(options.timeout ?? (process.env.BARK_RUNE_CAPTURE ? "60 seconds" : "4 seconds")),
		Effect.runPromise,
	)
