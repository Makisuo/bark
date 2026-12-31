import {
	type EngineName,
	type EngineSession,
	type SessionOptions,
	type SessionHandlers,
	type Extensions,
	type ExtensionRuntime,
	type Page,
	ScriptFailed,
	ExtensionInstallFailed,
} from "@bark/engine"
import { Effect, Option, Stream, type Scope } from "effect"
import { join } from "node:path"
import { extensionPackages } from "./extension-packages.ts"
import { followDarkReader } from "./dark-reader.ts"

const noExtensions: Extensions = {
	provider: () => undefined,
	list: () => [],
	has: () => false,
	icon: () => undefined,
	activate: () => Effect.fail(new ScriptFailed({ cause: "Extensions unavailable" })),
	install: (id) => Effect.fail(new ExtensionInstallFailed({ id, cause: "Extensions unavailable" })),
	uninstall: () => {},
	changes: Stream.empty,
	popups: Stream.empty,
	sidePanels: Stream.empty,
	sidePanelView: Option.none(),
	tabAdded: () => {},
	tabSelected: () => {},
	tabRemoved: () => {},
	menuItems: () => [],
	logs: () => [],
	popupDocument: Option.none(),
	badge: () => undefined,
	buttonFace: () => undefined,
	optionsPage: () => undefined,
}

/**
 * A profile has one install list. A click, grant or badge belongs to the engine
 * of the selected page, even when the last tab the other engine saw still exists.
 */
export const profileExtensions = (
	options: SessionOptions,
	handlers: SessionHandlers,
	sessions: ReadonlyMap<EngineName, EngineSession>,
	scope: Scope.Scope,
	runFork: (effect: Effect.Effect<void>) => void,
	engineOf: (page: Page) => EngineName,
) => {
	const runtimes = new Map<EngineName, ExtensionRuntime>()
	for (const [name, session] of sessions)
		if (session.extensionRuntime) runtimes.set(name, session.extensionRuntime)
	const entries = [...runtimes]
	const primary = entries.find(([, runtime]) => runtime.provider) ?? entries[0]
	if (!primary) return { extensions: noExtensions, ready: Effect.void, updates: Effect.void }
	const [defaultName, first] = primary
	const sources = [...runtimes.values()]

	const { catalog, ready, updates } = extensionPackages(
		{
			folder: options.extensionsPath ?? join(options.profilePath, "Extensions"),
			borrowed: options.borrowedExtensionsPath,
			preinstall: options.preinstall,
			approveInstall: (request) => handlers.extensions.approveInstall(request),
			runFork,
		},
		sources,
	)
	const selection: Array<Page> = []
	const activePage = () => {
		for (let index = selection.length - 1; index >= 0; index--) {
			const page = selection[index]
			if (page && !page.isDestroyed()) return page
			selection.splice(index, 1)
		}
		return undefined
	}
	const owner = (page: Page) => runtimes.get(engineOf(page))
	const current = () => {
		const page = activePage()
		return page ? owner(page) : first
	}
	const popupsOf = (source: ExtensionRuntime) =>
		source.popups.pipe(
			Stream.filter((popup) => {
				if (current() === source) return true
				// Loading a popup can finish after the user switches engines.
				popup.close()
				return false
			}),
			Stream.tap((popup) =>
				followDarkReader(
					popup,
					sources.filter(
						(other) => other !== source && other.support(popup.extension) === "Available",
					),
					scope,
				),
			),
		)
	const extensions: Extensions = {
		...noExtensions,
		...catalog,
		provider: first.provider ?? noExtensions.provider,
		popupDocument: first.popupDocument,
		optionsPage: first.optionsPage ?? noExtensions.optionsPage,
		list: () =>
			catalog.list().map((each) => ({
				...each,
				runtimes: [...sessions].map(([engine, session]) => ({
					engine,
					status: session.extensionRuntime?.support(each.id) ?? "Unavailable",
				})),
			})),
		changes: Stream.mergeAll([catalog.changes, ...sources.map((source) => source.changes)], {
			concurrency: "unbounded",
		}),
		popups: Stream.mergeAll(sources.map(popupsOf), { concurrency: "unbounded" }),
		sidePanels: Stream.mergeAll(
			sources.map((source) => source.sidePanels),
			{ concurrency: "unbounded" },
		),
		sidePanelView: Option.firstSomeOf(sources.map((source) => source.sidePanelView)),
		tabAdded: (page, window) => owner(page)?.tabAdded(page, window),
		tabRemoved: (page) => {
			const index = selection.indexOf(page)
			if (index !== -1) selection.splice(index, 1)
			owner(page)?.tabRemoved(page)
		},
		tabSelected: (page) => {
			const index = selection.indexOf(page)
			if (index !== -1) selection.splice(index, 1)
			if (!page.isDestroyed()) selection.push(page)
			owner(page)?.tabSelected(page)
		},
		menuItems: (page, request) => owner(page)?.menuItems(page, request) ?? [],
		badge: (id) => current()?.badge(id),
		buttonFace: (id) => current()?.buttonFace?.(id),
		// One engine's: each counts its own (`ExtensionLog.seq`).
		logs: sources.find((source) => source.logs !== undefined)?.logs ?? noExtensions.logs,
		activate: (ui, action) => {
			const target = current()
			const page = activePage()
			const name = page ? engineOf(page) : defaultName
			const runtime = runtimes.get(name)
			if (!target || (runtime && runtime.support(action.id) !== "Available")) {
				const loading = runtime?.support(action.id) === "Loading"
				return Effect.fail(
					new ScriptFailed({
						cause: loading
							? `This extension is still starting in ${name}.`
							: `This extension is unavailable in ${name}.`,
					}),
				)
			}
			return target.activate(ui, action)
		},
	}
	return { extensions, ready, updates }
}
