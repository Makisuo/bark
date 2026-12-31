import { Engine, type ExtensionRuntime, type HostWindow, type SessionHandlers } from "@bark/engine"
import { ProfileId } from "@bark/protocol"
import { Effect, Fiber, Option, Stream } from "effect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, onTestFinished } from "vitest"
import { chromium } from "./chromium/engine.ts"
import { DARK_READER } from "../content/dark-reader.ts"
import { nativeLine } from "./portable/native.ts"
import { nativeLayers } from "./portable/platform.ts"
import { webKitExtensions } from "./webkit/extensions.ts"
import { webKit } from "./webkit/bridge.ts"

const id = "ddkjiahejlhfcafbddmgiahcphecmpfh"
const unknown = "a".repeat(32)
const packages = [id, unknown, DARK_READER].map((id) => ({ id, path: "/extensions/" + id, version: "1" }))
const button = {
	id,
	menu: false,
	alignment: "bottom left",
	anchor: { x: 1, y: 2, width: 3, height: 4 },
} as const
const profile = ProfileId.make("work")

// Real adapter and native line with a fixed primary catalog. Only the native process
// is simulated on the WebKit side. Replies can arrive out of order.
const fixture = (
	storage: "Memory" | "Persistent" = "Persistent",
	keeps: { readonly persistent: boolean; readonly persistentUnderRoot?: boolean } = { persistent: true },
) => {
	const sent: Array<Record<string, unknown>> = []
	const line = nativeLine(
		(message) => {
			// SAFETY: nativeLine sends JSON objects.
			const request = JSON.parse(message) as Record<string, unknown>
			sent.push(request)
			if (request.op === "cookies")
				reply({ engine: request.engine, _tag: "Result", id: request.serial, value: [] })
			if (request.op === "create") reply({ _tag: "Ready", id: request.id })
			if (request.op === "script")
				reply({ _tag: "Result", id: request.serial, value: { width: 300, height: 400 } })
		},
		() => {},
	)
	const reply = (fields: Record<string, unknown>) =>
		line.receive(JSON.stringify({ engine: "webkit", ...fields }))
	let runtime: ExtensionRuntime | undefined

	const clicked: string[] = []
	const root = mkdtempSync(join(tmpdir(), "bark-hybrid-"))
	onTestFinished(() => rmSync(root, { recursive: true, force: true }))
	const primary = line.pages(chromium, root)
	const second = line.pages(webKit, root)
	const layer = nativeLayers({
		chrome: { ...line.chromeEvents, send: () => {}, quit: line.quit },
		host: { root, ...keeps, idStep: 1 },
		engines: [
			{
				...primary,
				hooks: {
					...(primary.hooks?.storesUnderRoot && { storesUnderRoot: true }),
					privateExtensions: true,
					extensionRuntime: () => ({
						popupDocument: Option.none(),
						support: () => "Available",
						retire: () => {},
						reconcile: () => Effect.void,
						badge: () => ({ text: "Chrome", color: "" }),
						activate: (_, action) =>
							Effect.sync(() => {
								clicked.push(action.id)
							}),
						tabAdded: () => {},
						tabSelected: () => {},
						tabRemoved: () => {},
						changes: Stream.empty,
						popups: Stream.empty,
						sidePanels: Stream.empty,
						sidePanelView: Option.none(),
						menuItems: () => [],
					}),
				},
			},
			{
				...second,
				hooks: {
					...second.hooks,
					extensionRuntime: (context) => {
						runtime = webKitExtensions(context)
						return runtime
					},
				},
			},
		],
	})
	const setup = Effect.gen(function* () {
		const engine = yield* Engine
		const trial = (yield* Engine).routes
		if (!trial) throw new Error("Missing hybrid engine")
		// SAFETY: the test never navigates, downloads or asks for permissions.
		const session = yield* engine.createSession(
			{
				profile,
				profilePath: root,
				storage,
				preinstall: [],
				extensionsPath: undefined,
				borrowedExtensionsPath: undefined,
			},
			{} as SessionHandlers,
		)
		const chrome = engine.createPageView(session).page
		const web = trial.createView(session, "WebKit").page
		const extensions = session.extensions
		// SAFETY: windows are identified by reference alone.
		const window = {} as HostWindow
		extensions.tabAdded(chrome, window)
		extensions.tabAdded(web, window)
		extensions.tabSelected(web)
		return {
			chrome,
			web,
			extensions,
			share: runtime?.reconcile,
			status: () => packages.map((p) => runtime?.support(p.id)),
		}
	})
	const requests = () => sent.filter((msg) => msg.action === "reconcile")
	const answer = (index: number, value: string[] | null) =>
		reply({ _tag: "Result", id: requests()[index]?.serial, value })
	return { layer, setup, sent, clicked, reply, requests, answer }
}

it("shares only supported packages and routes actions and badges to the selected engine", () => {
	const { layer, setup, sent, clicked, reply, requests, answer } = fixture()
	return Effect.runPromise(
		Effect.gen(function* () {
			const { chrome, web, extensions, share, status } = yield* setup
			yield* web.run("Promise.resolve(true)", "await")
			const wait = sent.find((each) => each.op === "script")
			expect(wait).toMatchObject({ awaitPromise: true })
			expect(wait).not.toHaveProperty("gesture")
			const load = yield* share!(packages).pipe(Effect.forkScoped({ startImmediately: true }))
			expect(requests()).toMatchObject([
				{ engine: "webkit", profile, packages: [packages[0], packages[2]] },
			])
			expect(status()).toEqual(["Loading", "Unavailable", "Loading"])
			answer(0, [id])
			yield* Fiber.join(load)
			expect(status()).toEqual(["Available", "Unavailable", "Failed"])
			const badge = { _tag: "ExtensionBadge", profile, id: web.id, extension: id, text: "2" }
			reply({ ...badge, profile: "other" })
			reply({ ...badge, id: chrome.id })
			expect(extensions.badge?.(id)).toBeUndefined()
			reply(badge)
			expect(extensions.badge?.(id)?.text).toBe("2")
			expect(yield* Effect.isFailure(extensions.activate(chrome, { ...button, id: unknown }))).toBe(
				true,
			)
			yield* extensions.activate(chrome, button)
			expect(sent).toContainEqual(
				expect.objectContaining({ op: "create", extensionPopup: { extension: id, page: web.id } }),
			)
			expect(clicked).toEqual([])
			extensions.tabSelected(chrome)
			expect(extensions.badge?.(id)?.text).toBe("Chrome")
			yield* extensions.activate(chrome, button)
			expect(clicked).toEqual([id])
			extensions.tabRemoved(web)
			expect(sent.filter((each) => each.op === "extensionTab").map((each) => each.action)).toEqual([
				"attach",
				"select",
				"detach",
			])
		}).pipe(Effect.scoped, Effect.provide(layer)),
	)
})

it("ignores a late worker result after uninstall and accepts older WebKit's unsupported reply", () => {
	const { layer, setup, answer, requests } = fixture()
	return Effect.runPromise(
		Effect.gen(function* () {
			const { share, status } = yield* setup
			const first = yield* share!(packages).pipe(Effect.forkScoped({ startImmediately: true }))
			const next = yield* share!([], id).pipe(Effect.forkScoped({ startImmediately: true }))
			expect(requests()[1]).toMatchObject({ packages: [], removed: id })
			answer(1, [])
			yield* Fiber.join(next)
			answer(0, [id])
			yield* Fiber.join(first)
			expect(status()[0]).toBe("Unavailable")
			const old = yield* share!(packages).pipe(Effect.forkScoped({ startImmediately: true }))
			answer(2, null)
			yield* Fiber.join(old)
			expect(status()[0]).toBe("Unavailable")
		}).pipe(Effect.scoped, Effect.provide(layer)),
	)
})

it("never loads or routes an extension to a private WebKit tab", () => {
	const { layer, setup, clicked, sent } = fixture("Memory")
	return Effect.runPromise(
		Effect.gen(function* () {
			const { share, extensions, chrome } = yield* setup
			expect(share).toBeUndefined()
			expect(sent.some((each) => each.extensionTab || each.op === "extensionTab")).toBe(false)
			expect(yield* Effect.isFailure(extensions.activate(chrome, button))).toBe(true)
			expect(clicked).toEqual([])
		}).pipe(Effect.scoped, Effect.provide(layer)),
	)
})

it("falls back through live selection history when a selected tab is removed or destroyed", () => {
	const { layer, setup, reply, answer } = fixture()
	return Effect.runPromise(
		Effect.gen(function* () {
			const { chrome, web, extensions, share } = yield* setup
			const load = yield* share!(packages).pipe(Effect.forkScoped({ startImmediately: true }))
			answer(0, [id])
			yield* Fiber.join(load)
			reply({ _tag: "ExtensionBadge", profile, id: web.id, extension: id, text: "Web" })
			// Selection order: web -> chrome. Badge comes from chrome.
			extensions.tabSelected(chrome)
			expect(extensions.badge?.(id)?.text).toBe("Chrome")
			// Removing chrome falls back to the previous live selection (web), not default.
			extensions.tabRemoved(chrome)
			expect(extensions.badge?.(id)?.text).toBe("Web")
			// Re-adding and selecting a destroyed page falls back to the live page (web) as well.
			const gone = { ...chrome, isDestroyed: () => true }
			extensions.tabSelected(gone)
			expect(extensions.badge?.(id)?.text).toBe("Web")
		}).pipe(Effect.scoped, Effect.provide(layer)),
	)
})

it.each([
	["a smoke run", { persistent: false, persistentUnderRoot: true }, true, false],
	["a run that keeps nothing", { persistent: false }, false, false],
	["a person's Bark", { persistent: true }, true, true],
] as const)(
	"keeps on disk, in %s, only the stores it may",
	async (_, keeps, chromiumOnDisk, webKitOnDisk) => {
		const { layer, setup, sent } = fixture("Persistent", keeps)
		await Effect.runPromise(setup.pipe(Effect.scoped, Effect.provide(layer)))
		const onDisk = (engine: string) =>
			sent
				.filter((each) => each.engine === engine && each.op === "create" && each.profile === profile)
				.map((each) => typeof each.store === "string")
		expect(onDisk("chromium")).toEqual([chromiumOnDisk])
		expect(onDisk("webkit")).toEqual([webKitOnDisk])
	},
)
