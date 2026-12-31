import {
	type ExtensionBadge,
	type ExtensionPackage,
	type ExtensionPopup,
	type ExtensionRuntime,
	type HostWindow,
	type Page,
	ScriptFailed,
	type View,
	type ExtensionSupport,
} from "@bark/engine"
import { Effect, Option, Schema, Stream } from "effect"
import { DARK_READER } from "../../content/dark-reader.ts"
import { extensionPopup } from "../extension-popup.ts"
import type { ExtensionsContext } from "../portable/platform.ts"
import { events } from "../portable/transport.ts"

// Only Store packages exercised against the native host. Unrecognized packages
// continue to run on Chromium and are never given access to a WebKit page.
const supported = new Set(["ddkjiahejlhfcafbddmgiahcphecmpfh", DARK_READER])
const loadedIds = Schema.decodeUnknownOption(Schema.Array(Schema.String))
const Badge = Schema.TaggedStruct("ExtensionBadge", {
	profile: Schema.String,
	id: Schema.Int,
	extension: Schema.String,
	text: Schema.String,
})
const decodeBadge = Schema.decodeUnknownOption(Schema.fromJsonString(Badge))
const listeners = new Map<string, (badge: typeof Badge.Type) => void>()

export const extensionBadge = (line: string) => {
	const badge = decodeBadge(line)
	if (Option.isNone(badge)) return false
	listeners.get(badge.value.profile)?.(badge.value)
	return true
}

export const webKitExtensions = (host: ExtensionsContext): ExtensionRuntime => {
	const changes = events<void>()
	const popups = events<ExtensionPopup>()
	const windows = new WeakMap<HostWindow, number>()
	const tabs = new Map<Page, number>()
	const badges = new Map<string, ExtensionBadge>()
	const status = new Map<string, ExtensionSupport>()
	let nextWindow = 0
	let selected: Page | undefined
	let open: { id: string; view: View } | undefined
	let previous = "[]"
	let generation = 0
	let retired = false

	const close = () => {
		const before = open
		open = undefined
		before?.view.page.close()
	}
	listeners.set(host.options.profile, ({ id, extension, text }) => {
		if (retired || id !== selected?.id || !status.has(extension)) return
		if ((badges.get(extension)?.text ?? "") === text) return
		if (text === "") badges.delete(extension)
		else badges.set(extension, { text, color: "" })
		changes.emit()
	})
	const reconcile = (packages: ReadonlyArray<ExtensionPackage>, removed?: string) =>
		Effect.gen(function* () {
			const wanted = packages.filter((each) => supported.has(each.id))
			const key = JSON.stringify(wanted)
			const forget = removed && supported.has(removed) && !wanted.some((each) => each.id === removed)
			if (retired || (!forget && key === previous)) return
			previous = key
			const current = ++generation
			status.clear()
			for (const each of wanted) status.set(each.id, "Loading")
			for (const id of badges.keys()) if (!status.has(id)) badges.delete(id)
			if (open && !status.has(open.id)) close()
			changes.emit()
			const response = yield* host
				.request({ action: "reconcile", packages: wanted, ...(forget && { removed }) })
				.pipe(
					Effect.catch((error) =>
						Effect.logWarning("WebKit extension setup failed", error).pipe(Effect.as(undefined)),
					),
				)
			if (retired || current !== generation) return
			const loaded = Option.getOrUndefined(loadedIds(response))
			for (const each of wanted)
				status.set(
					each.id,
					response === null ? "Unavailable" : loaded?.includes(each.id) ? "Available" : "Failed",
				)
			changes.emit()
		})
	return {
		popupDocument: Option.some((id: string) =>
			Effect.gen(function* () {
				if (status.get(id) !== "Available" || retired)
					return yield* new ScriptFailed({ cause: "Missing extension popup" })
				const view = yield* Effect.acquireRelease(
					Effect.sync(() => host.createView({ extension: id, page: 0 })),
					(view) => Effect.sync(view.page.close),
				)
				yield* view.ready.pipe(Effect.mapError((cause) => new ScriptFailed({ cause })))
				return view.page
			}),
		),
		accepts: (id) => supported.has(id),
		reconcile,
		support: (id) => status.get(id) ?? "Unavailable",
		busy: (id) => open?.id === id,
		badge: (id) => (status.get(id) === "Available" ? badges.get(id) : undefined),
		changes: changes.stream,
		popups: popups.stream,
		// WebKit has no `sidePanel`.
		sidePanels: Stream.empty,
		sidePanelView: Option.none(),
		tabAdded: (page, window) => {
			if (tabs.has(page)) return
			const id = windows.get(window) ?? ++nextWindow
			windows.set(window, id)
			tabs.set(page, id)
			host.tab("attach", page.id, id)
		},
		tabSelected: (page) => {
			const window = tabs.get(page)
			if (window === undefined) return
			if (selected !== page) {
				close()
				badges.clear()
			}
			selected = page
			host.tab("select", page.id, window)
		},
		tabRemoved: (page) => {
			const window = tabs.get(page)
			if (window === undefined) return
			if (selected === page) {
				close()
				selected = undefined
				badges.clear()
			}
			tabs.delete(page)
			host.tab("detach", page.id, window)
		},
		menuItems: () => [],
		activate: (_ui, action) =>
			Effect.gen(function* () {
				if (action.menu) return
				const page = selected
				if (!page || page.isDestroyed() || status.get(action.id) !== "Available")
					return yield* new ScriptFailed({
						cause: "This extension is unavailable in this WebKit tab.",
					})
				if (open?.id === action.id) return close()
				close()
				const view = host.createView({ extension: action.id, page: page.id })
				open = { id: action.id, view }
				yield* view.ready.pipe(
					Effect.timeout("8 seconds"),
					Effect.mapError(() => new ScriptFailed({ cause: "WebKit could not open this popup." })),
					Effect.onError(() =>
						Effect.sync(() => {
							if (open?.view === view) close()
						}),
					),
				)
				const popup = yield* extensionPopup(view, action, () => {
					if (open?.view === view) close()
				})
				if (open?.view === view && !view.page.isDestroyed()) popups.emit(popup)
			}),
		retire: () => {
			retired = true
			close()
			listeners.delete(host.options.profile)
			tabs.clear()
		},
	}
}
