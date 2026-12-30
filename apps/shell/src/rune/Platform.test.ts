import { Engine, PageEngine, type SessionHandlers, type ExtensionPackage } from "@bark/engine"
import { ProfileId } from "@bark/protocol"
import { Effect, Layer, Option, Stream } from "effect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, onTestFinished } from "vitest"
import { nativeLayers } from "../engine/portable/platform.ts"
import { nativeLine } from "../engine/portable/native.ts"
import { HostViews, PortableHost } from "../engine/portable/views.ts"
import { writeExtensionFixture, POPUP_CHECK_EXTENSION } from "../engine/trial/extension-fixture.ts"
import { connectEngine, RuneEngines } from "./Platform.ts"

it("runs a scoped renderer beside a native adapter and loads the profile catalog without Chromium", async () => {
	const root = mkdtempSync(join(tmpdir(), "bark-renderer-"))
	onTestFinished(() => rmSync(root, { recursive: true, force: true }))
	const id = writeExtensionFixture(root)
	const loaded: ExtensionPackage[] = []
	let closed = false
	let retired = false
	const direct = Layer.effect(
		PageEngine,
		Effect.gen(function* () {
			const views = yield* HostViews
			expect(views.nextId()).toBe(1)
			expect((yield* PortableHost).root).toBe(root)
			yield* Effect.addFinalizer(() =>
				Effect.sync(() => {
					closed = true
				}),
			)
			return PageEngine.of({
				name: "Text",
				version: "Text 1",
				runtimeVersions: {},
				processesGone: Stream.empty,
				automation: undefined,
				capabilities: {
					extensions: true,
					asksToLeave: false,
					isolatedWorlds: false,
					downloadsWithoutPage: false,
					pictureInPicture: false,
					widevine: "Unsupported",
					countsBlocked: false,
					unsupported: [],
				},
				createPageView: () => {
					throw new Error("No page needed")
				},
				setContentRules: () => {},
				handleCertificates: () => Effect.void,
				createSession: ({ profile }) =>
					Effect.succeed({
						profile,
						ready: Effect.void,
						clearData: () => Effect.void,
						clearSiteData: Effect.void,
						clearCache: Effect.void,
						download: () => {},
						setPageMenu: Option.none(),
						extensionRuntime: {
							support: (key) =>
								loaded.some((p) => p.id === key) ? "Available" : "Unavailable",
							reconcile: (packages) =>
								Effect.sync(() => {
									loaded.splice(0, loaded.length, ...packages)
								}),
							retire: () => {
								retired = true
							},
							popupDocument: Option.none(),
							popups: Stream.empty,
							sidePanels: Stream.empty,
							sidePanelView: Option.none(),
							changes: Stream.empty,
							badge: () => undefined,
							tabAdded: () => {},
							tabSelected: () => {},
							tabRemoved: () => {},
							activate: () => Effect.void,
							menuItems: () => [],
						},
					}),
			})
		}),
	)
	const messages: string[] = []
	const line = nativeLine(
		(message) => messages.push(message),
		() => {},
	)
	const adapters = RuneEngines.layer(
		{ name: "Text", layer: direct },
		{ name: "Canvas", isolatedWorlds: false, hooks: { cookies: false } },
	)
	await Effect.runPromise(
		Effect.gen(function* () {
			const registrations = yield* RuneEngines
			const layers = nativeLayers({
				host: { root, persistent: false, idStep: 1 },
				chrome: { ...line.chromeEvents, send: () => {}, quit: line.quit },
				engines: registrations.map((entry) => connectEngine(entry, line, root)),
			})
			yield* Effect.gen(function* () {
				const engine = yield* Engine
				expect(engine.routes?.names).toEqual(["Text", "Canvas"])
				const session = yield* engine.createSession(
					{
						profile: ProfileId.make("a"),
						storage: "Persistent",
						profilePath: root,
						extensionsPath: undefined,
						borrowedExtensionsPath: undefined,
						preinstall: [],
					},
					// SAFETY: No page is created and discovery never asks to install a package.
					{} as SessionHandlers,
				)
				yield* session.ready
				expect(loaded.map((p) => p.id)).toEqual([id])
				expect(session.extensions.list()).toEqual([
					{
						id,
						name: POPUP_CHECK_EXTENSION,
						version: "1.0",
						shortcut: "⇧⌘X",
						runtimes: [
							{ engine: "Text", status: "Available" },
							{ engine: "Canvas", status: "Unavailable" },
						],
					},
				])
				expect(yield* Effect.isFailure(session.extensions.install("../invalid"))).toBe(true)
			}).pipe(Effect.scoped, Effect.provide(layers))
		}).pipe(Effect.provide(adapters)),
	)
	expect(closed).toBe(true)
	expect(retired).toBe(true)
	expect(messages.some((message) => message.includes('"engine":"text"'))).toBe(false)
	expect(messages.some((message) => message.includes('"engine":"canvas"'))).toBe(true)
})
