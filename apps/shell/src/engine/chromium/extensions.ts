/** Chromium's execution of packages selected by Bark, including toolbar actions and tab grants. */
import {
	type ExtensionAction,
	type ExtensionBadge,
	type ExtensionFace,
	type ExtensionPopup,
	type ExtensionRuntime,
	type HostWindow,
	type Page,
	ScriptFailed,
	SidePanelRequest,
	type View,
} from "@bark/engine"
import { manifestOptionsPage } from "@bark/engine/extension-manifest"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, FileSystem, Option, Schema } from "effect"
import { homedir } from "node:os"
import { join } from "node:path"
import { manifestIn } from "../../content/extension-packages.ts"
import { events, type ExtensionsRequest, type RequestFailed } from "../portable/transport.ts"
import { extensionPopup, POPUP_MAX, POPUP_MIN } from "../extension-popup.ts"
import { type PopupTabs, popupScript } from "./popup-script.ts"
import { SIDE_PANEL_SCRIPT, SIDE_PANEL_TOLD } from "./side-panel-script.ts"
import { ask, newToken, TAB_IDS_ID, TAB_IDS_VERSION, tabIdsFiles } from "./tab-ids.ts"

/** What a profile's extensions need of the Chromium engine they run in. */
export interface ChromiumExtensionsHost {
	/** Where the extensions installed in this profile are unpacked, each `<id>/<version>`. */
	readonly folder: string
	/** Asks `bark-chromium`. */
	// BOUNDARY: its answer, which is decoded here.
	readonly request: (request: ExtensionsRequest) => Effect.Effect<unknown, RequestFailed>
	/** A page of the profile's, out of any window, that runs `script`, if any, before each document's own. */
	readonly createView: (script?: string) => View
	/**
	 * Native messaging (`runtime.connectNative`): the folder Chrome looks in for the hosts' manifests, and
	 * the other browsers' folders whose manifests it takes, as their apps installed them there, for the
	 * extensions the person installed that they name.
	 */
	readonly nativeHosts: { readonly folder: string; readonly from: ReadonlyArray<string> }
	/** Runs badge reads for as long as the profile's session. */
	readonly runFork: <A, E>(effect: Effect.Effect<A, E>) => unknown
	/**
	 * Has `watch` told when an extension's button changes over a page, or (`page` 0) every page; only in
	 * Bark's build of CEF, whose pages are Chrome's tabs (`tabs.rs`).
	 */
	readonly watchActions: (watch: (extension: string, page: number) => void) => void
}

/** A folder as Chrome lists it (`prettifiedPath`), with the home folder as `~`, made whole again. */
const fullPath = (path: string) =>
	path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path

/** An extension Chrome has, as `extensions.rs` lists it. */
const Installed = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	version: Schema.String,
	enabled: Schema.Boolean,
	path: Schema.NullOr(Schema.String),
})
type Installed = typeof Installed.Type
const decodeList = Schema.decodeUnknownEffect(Schema.Array(Installed))
const PermissionsManifest = Schema.Struct({ permissions: Schema.optionalKey(Schema.Array(Schema.Unknown)) })
const decodePermissions = Schema.decodeUnknownOption(PermissionsManifest)
/** A native messaging host's manifest: the extensions it lets start it (`chrome-extension://<id>/`). */
const NativeHost = Schema.Struct({ allowed_origins: Schema.Array(Schema.String) })
const decodeNativeHost = Schema.decodeUnknownOption(Schema.fromJsonString(NativeHost))
const PopupManifest = Schema.Struct({
	action: Schema.optionalKey(Schema.Struct({ default_popup: Schema.optionalKey(Schema.String) })),
	browser_action: Schema.optionalKey(Schema.Struct({ default_popup: Schema.optionalKey(Schema.String) })),
	page_action: Schema.optionalKey(Schema.Struct({ default_popup: Schema.optionalKey(Schema.String) })),
})
const decodePopupManifest = Schema.decodeUnknownOption(PopupManifest)
const SidePanelManifest = Schema.Struct({
	side_panel: Schema.optionalKey(Schema.Struct({ default_path: Schema.optionalKey(Schema.String) })),
})
const decodeSidePanelManifest = Schema.decodeUnknownOption(SidePanelManifest)
/**
 * What Chrome did with a click on a toolbar button over a tab of its own (`tabs.rs` in `bark-chromium`):
 * its popup is to show, its side panel is to toggle, or neither as the extension was told. Null, which
 * decodes to nothing, when Chrome cannot run it: stock CEF, whose pages are not its tabs.
 */
const Clicked = Schema.Struct({
	popup: Schema.optionalKey(Schema.String),
	sidePanel: Schema.optionalKey(Schema.Boolean),
})
const decodeClicked = Schema.decodeUnknownOption(Clicked)
/** What a button shows over a tab, as Chrome says (`bark_cef_action_state`); null in stock CEF. */
const ActionState = Schema.Struct({
	badge: Schema.String,
	badgeColor: Schema.String,
	title: Schema.optionalKey(Schema.String),
	/** The icon the extension set, as PNG `data:` URLs by their scale; none when it is its manifest's. */
	icon: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
})
const decodeActionState = Schema.decodeUnknownOption(ActionState)

/**
 * `rgba(r,g,b,a)`, as `bark_cef_action_state` gives a colour, as `#rrggbbaa`; any other as it is. A clear
 * one is an extension that set none, which Chrome draws in its own colour: that is the empty string.
 */
export const hexColor = (color: string) => {
	const parts = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(color.replaceAll(" ", ""))
	if (parts === null) return color
	const byte = (value: number) =>
		Math.max(0, Math.min(255, Math.round(value)))
			.toString(16)
			.padStart(2, "0")
	const [, r, g, b, a] = parts
	if (Number(a) === 0) return ""
	return `#${byte(Number(r))}${byte(Number(g))}${byte(Number(b))}${byte(Number(a) * 255)}`
}

/** What a button's state says of how it looks: the sharpest icon the extension set, and its words. */
const faceOf = ({ title, icon }: typeof ActionState.Type): ExtensionFace | undefined => {
	const sharpest = Object.entries(icon ?? {}).toSorted(([a], [b]) => Number(b) - Number(a))[0]?.[1]
	if (sharpest === undefined && (title === undefined || title === "")) return undefined
	return {
		...(sharpest !== undefined && { icon: sharpest }),
		...(title !== undefined && title !== "" && { title }),
	}
}

/** Whether an extension declares `activeTab`, which Chrome grants it on its button's click. */
export const declaresActiveTab = (manifest: unknown) =>
	Option.getOrUndefined(decodePermissions(manifest))?.permissions?.includes("activeTab") === true

/** The page a toolbar button opens, as its manifest names it; none for one that only hears the click. */
export const popupOf = (manifest: unknown): string | undefined => {
	const decoded = Option.getOrUndefined(decodePopupManifest(manifest))
	const popup =
		decoded?.action?.default_popup ??
		decoded?.browser_action?.default_popup ??
		decoded?.page_action?.default_popup
	return popup === undefined || popup === "" ? undefined : popup.replace(/^\/+/, "")
}

/** The address of `extension`'s side panel, as its manifest names it; none for a page outside the extension. */
export const sidePanelOf = (extension: string, manifest: unknown): string | undefined => {
	const path = Option.getOrUndefined(decodeSidePanelManifest(manifest))?.side_panel?.default_path
	if (path === undefined || path === "") return undefined
	const root = `chrome-extension://${extension}/`
	const url = URL.parse(path, root)?.href
	return url?.startsWith(root) ? url : undefined
}

/** Whether the popup was told of Bark's tabs (`popup-script.ts`): its `tabs.query` is not Chrome's own. */
const TOLD = `!String(globalThis.chrome?.tabs?.query).includes("[native code]")`

export const chromiumExtensions = (host: ChromiumExtensionsHost): ExtensionRuntime => {
	let installed: ReadonlyArray<Installed> = []
	const changes = events<void>()
	const popups = events<ExtensionPopup>()
	const sidePanels = events<SidePanelRequest>()
	/** The pages of the profile's tabs, as the browser tells them (`tabAdded`), and the one selected. */
	const tabs = new Set<Page>()
	let selected: Page | undefined
	let open: { readonly extension: string; readonly view: View } | undefined
	/** The side panels' pages, by address: one that has closed is destroyed, and goes as the next opens. */
	const panels = new Map<Page, string>()
	/** What each extension's button shows over the selected tab, when it shows anything. */
	let badges: ReadonlyMap<string, ExtensionBadge> = new Map()
	/** And what it drew the button as there, when not as its manifest does. */
	let faces: ReadonlyMap<string, ExtensionFace> = new Map()
	/** The folder Chrome has Bark's own extension from, which it is not listed with (`tab-ids.ts`). */
	let tabIdsPath: string | undefined
	const files = NodeServices.layer
	/** What Chrome has now, which every reader of the list sees from then on. */
	const refresh = (answer: unknown) =>
		decodeList(answer).pipe(
			Effect.flatMap((list) => {
				const before = JSON.stringify(installed)
				const own = list.find((each) => each.id === TAB_IDS_ID)?.path
				tabIdsPath = own === undefined || own === null ? undefined : fullPath(own)
				// Chrome's own extensions (its PDF viewer, say) and Bark's are no extensions of the person's.
				installed = list.flatMap((each) =>
					each.path === null || each.id === TAB_IDS_ID
						? []
						: [{ ...each, path: fullPath(each.path) }],
				)
				if (JSON.stringify(installed) === before) return Effect.succeed(installed)
				changes.emit()
				return Effect.succeed(installed)
			}),
		)
	const list = host.request({ action: "list" }).pipe(Effect.flatMap(refresh))
	const load = (path: string) => host.request({ action: "load", path }).pipe(Effect.flatMap(refresh))

	/**
	 * Writes Bark's own extension into the profile's folder and has Chrome load it, if it has not this
	 * version: an older one Chrome still has is replaced (the same key, so the same id) and its files go.
	 */
	const startTabIds = Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const folder = join(host.folder, TAB_IDS_ID, TAB_IDS_VERSION)
		yield* fs.makeDirectory(folder, { recursive: true })
		for (const [name, text] of Object.entries(tabIdsFiles))
			yield* fs.writeFileString(join(folder, name), text)
		if (tabIdsPath !== folder) yield* load(folder)
		yield* discard(TAB_IDS_ID, folder)
	}).pipe(Effect.ignore({ log: "Warn", message: "Bark's extension of tab ids did not load" }))

	/**
	 * Gives Chrome the native messaging hosts the person's apps installed for other browsers, for the
	 * extensions the person installed here: a host's manifest names its program and the extensions allowed
	 * to start it, the same in every browser, and only one naming an installed extension is taken. Each is
	 * taken again as Bark starts and as an extension is installed, so it follows the app's updates; a copy
	 * no installed extension is named in any more goes, and one only Bark has is left alone.
	 */
	const startNativeHosts = Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const { folder, from } = host.nativeHosts
		const origins = new Set(installed.map((each) => `chrome-extension://${each.id}/`))
		yield* fs.makeDirectory(folder, { recursive: true })
		const taken = new Set<string>()
		for (const source of from) {
			if (!(yield* fs.exists(source))) continue
			for (const name of yield* fs.readDirectory(source)) {
				if (!name.endsWith(".json") || taken.has(name)) continue
				const text = yield* fs.readFileString(join(source, name)).pipe(Effect.orElseSucceed(() => ""))
				const allowed = Option.getOrUndefined(decodeNativeHost(text))?.allowed_origins ?? []
				const copy = join(folder, name)
				if (allowed.some((origin) => origins.has(origin))) {
					taken.add(name)
					yield* fs.writeFileString(copy, text).pipe(Effect.ignore)
				} else {
					// A copy of this very manifest, which an extension it named was installed for, goes.
					const held = yield* fs.readFileString(copy).pipe(Effect.orElseSucceed(() => undefined))
					if (held === text) yield* fs.remove(copy).pipe(Effect.ignore)
				}
			}
		}
	}).pipe(
		Effect.provide(files),
		Effect.ignore({ log: "Warn", message: "The native messaging hosts were not copied" }),
	)

	/** Removes every folder of `id`'s but `keep`, and its own folder when nothing is left in it. */
	const discard = (id: string, keep?: string) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem
			const root = join(host.folder, id)
			if (!(yield* fs.exists(root))) return
			for (const version of yield* fs.readDirectory(root))
				if (join(root, version) !== keep)
					yield* fs.remove(join(root, version), { recursive: true, force: true })
			if ((yield* fs.readDirectory(root)).length === 0) yield* fs.remove(root, { recursive: true })
		}).pipe(Effect.ignore({ log: "Warn", message: "An extension's files were left behind" }))

	/** Hands a page a fresh token (`tab-ids.ts`) and gives it back; a page that cannot run it still has one. */
	const tokenOf = (page: Page) => {
		const token = newToken()
		return page.run(ask(token)).pipe(Effect.ignore, Effect.as(token))
	}

	const closePopup = () => {
		const shown = open
		open = undefined
		if (shown !== undefined && !shown.view.page.isDestroyed()) shown.view.page.close()
	}

	/**
	 * Shows `extension`'s popup at `url`, hanging from the button `action` was clicked at. `script`, when
	 * given, runs before the popup's own (`popup-script.ts`).
	 */
	const showPopup = (extension: string, url: string, action: ExtensionAction, script?: string) =>
		Effect.gen(function* () {
			const view = host.createView(script)
			// Laid out as wide as it may be and as short, then measured as it asks: its height is its content's.
			view.setBounds({ x: 0, y: 0, width: POPUP_MAX.width, height: POPUP_MIN })
			open = { extension, view }
			yield* view.page.loadAndWait(url)
			// A new page's scripts go in as its first document loads, and may miss it: the popup then loads
			// again, with them in.
			const told =
				script === undefined
					? true
					: yield* view.page.run(TOLD).pipe(Effect.orElseSucceed(() => true))
			if (told === false) yield* view.page.loadAndWait(url)
			const popup = yield* extensionPopup(view, action, () => {
				if (open?.view === view) closePopup()
				else if (!view.page.isDestroyed()) view.page.close()
			})
			if (!view.page.isDestroyed()) popups.emit(popup)
		})

	/** A side panel's page, on its way to `url`, that knows it is no tab (`side-panel-script.ts`). */
	const sidePanelView = (url: string) => {
		const view = host.createView(SIDE_PANEL_SCRIPT)
		for (const page of panels.keys()) if (page.isDestroyed()) panels.delete(page)
		panels.set(view.page, url)
		host.runFork(
			Effect.gen(function* () {
				yield* view.page.loadAndWait(url)
				// As a popup's, its script may miss the first document: the panel then loads again, with it in.
				const told = yield* view.page.run(SIDE_PANEL_TOLD).pipe(Effect.orElseSucceed(() => true))
				if (told === false) yield* view.page.loadAndWait(url)
			}).pipe(Effect.ignore({ log: "Warn", message: "An extension's side panel did not load" })),
		)
		return view
	}

	/** Asks Chrome to run the click over the selected tab, as its toolbar does; nothing when it cannot. */
	const runInChrome = (extension: string) =>
		selected === undefined
			? Effect.succeed(Option.none<typeof Clicked.Type>())
			: host
					.request({ action: "run", extension, page: selected.id })
					.pipe(Effect.map(decodeClicked), Effect.orElseSucceed(Option.none<typeof Clicked.Type>))

	/** Asks Chrome what each extension's button shows over the selected tab, and says so if it changed. */
	const readBadges = (only?: string) =>
		Effect.gen(function* () {
			const page = selected
			if (page === undefined) return
			const ids =
				only === undefined ? installed.filter((each) => each.enabled).map((each) => each.id) : [only]
			const next = new Map(only === undefined ? [] : badges)
			const nextFaces = new Map(only === undefined ? [] : faces)
			for (const id of ids) {
				const state = Option.getOrUndefined(
					decodeActionState(
						yield* host
							.request({ action: "state", extension: id, page: page.id })
							.pipe(Effect.orElseSucceed(() => null)),
					),
				)
				next.delete(id)
				if (state !== undefined && state.badge !== "")
					next.set(id, { text: state.badge, color: hexColor(state.badgeColor) })
				nextFaces.delete(id)
				const face = state && faceOf(state)
				if (face !== undefined) nextFaces.set(id, face)
			}
			if (page !== selected) return
			const same =
				next.size === badges.size &&
				[...next].every(([id, badge]) => {
					const was = badges.get(id)
					return was?.text === badge.text && was.color === badge.color
				}) &&
				nextFaces.size === faces.size &&
				[...nextFaces].every(([id, face]) => {
					const was = faces.get(id)
					return was?.icon === face.icon && was?.title === face.title
				})
			badges = next
			faces = nextFaces
			if (!same) changes.emit()
		})

	host.watchActions((extension, page) => {
		if (selected !== undefined && (page === 0 || page === selected.id))
			host.runFork(readBadges(extension))
	})

	const activate = (_ui: Page, action: ExtensionAction) =>
		Effect.gen(function* () {
			// The button's menu is Bark's own (`extension-menu.ts`): Chrome's is its toolbar's.
			if (action.menu) return
			const extension = installed.find((each) => each.id === action.id)
			if (extension === undefined || extension.path === null)
				return yield* new ScriptFailed({ cause: `No extension ${action.id}` })
			if (open?.extension === extension.id) return closePopup()
			closePopup()
			// With Bark's build of Chromium the tab is Chrome's own, and Chrome runs the click: the extension
			// is given the tab (`activeTab`), and told of the click (`action.onClicked`) or its popup shows.
			const clicked = yield* runInChrome(extension.id)
			if (Option.isSome(clicked)) {
				const { popup, sidePanel } = clicked.value
				if (sidePanel === true) {
					// Chrome says only that the panel is to toggle: the page is the manifest's.
					const url = sidePanelOf(extension.id, manifestIn(extension.path))
					if (url === undefined)
						return yield* new ScriptFailed({
							cause: `${extension.name} opens a side panel, but its manifest names no page for it`,
						})
					sidePanels.emit(SidePanelRequest.Toggle({ extension: extension.id, url }))
					return
				}
				if (popup !== undefined) yield* showPopup(extension.id, popup, action)
				return
			}
			// Stock CEF: the tab is no tab of Chrome's, and the popup is told Bark's tabs itself.
			const manifest = manifestIn(extension.path)
			const popup = popupOf(manifest)
			// Chrome sends `action.onClicked` from its toolbar, which Bark's pages are outside of.
			if (popup === undefined)
				return yield* new ScriptFailed({
					cause: `${extension.name} has no popup, and its button's click (action.onClicked) cannot reach it from Bark`,
				})
			const pages = [...tabs].filter((page) => !page.isDestroyed())
			const tokens = yield* Effect.forEach(pages, tokenOf, { concurrency: "unbounded" })
			const known: PopupTabs = {
				resolver: TAB_IDS_ID,
				active: selected === undefined ? undefined : tokens[pages.indexOf(selected)],
				all: tokens,
				...(selected !== undefined &&
					declaresActiveTab(manifest) && { url: selected.url(), title: selected.title() }),
			}
			yield* showPopup(
				extension.id,
				`chrome-extension://${extension.id}/${popup}`,
				action,
				popupScript(known),
			)
		}).pipe(Effect.withSpan("ChromiumExtensions.activate", { attributes: { id: action.id } }))

	return {
		borrowed: true,
		disabled: list.pipe(
			Effect.map((entries) => entries.filter((entry) => !entry.enabled).map((entry) => entry.id)),
			Effect.orElseSucceed(() => []),
		),
		support: (id) =>
			installed.some((each) => each.id === id && each.enabled) ? "Available" : "Unavailable",
		runs: ({ id, path }) =>
			installed.some((each) => each.id === id && each.path === path && each.enabled),
		busy: (id) =>
			open?.extension === id ||
			[...panels].some(
				([page, url]) => !page.isDestroyed() && url.startsWith(`chrome-extension://${id}/`),
			),
		retire: closePopup,
		reconcile: (packages, removed) =>
			Effect.gen(function* () {
				if (removed) {
					if (open?.extension === removed) closePopup()
					yield* host.request({ action: "remove", extension: removed })
					yield* list
				}
				if (packages.length) {
					yield* startTabIds
					for (const { path, id } of packages)
						if (!installed.some((each) => each.path === path && each.id === id))
							yield* load(path).pipe(
								Effect.ignore({ log: "Warn", message: "Could not load extension" }),
							)
				}
				yield* startNativeHosts
			}).pipe(
				Effect.provide(files),
				Effect.ignore({ log: "Warn", message: "Could not update Chromium extensions" }),
			),
		popupDocument: Option.some((id: string) =>
			Effect.gen(function* () {
				const path = installed.find((each) => each.id === id && each.enabled)?.path
				const popup = path && popupOf(manifestIn(path))
				if (!popup) return yield* new ScriptFailed({ cause: "Missing extension popup" })
				const page = yield* Effect.acquireRelease(
					Effect.sync(() => host.createView().page),
					(page) => Effect.sync(page.close),
				)
				yield* page.loadAndWait(`chrome-extension://${id}/${popup}`)
				return page
			}),
		),
		provider: (provider) => {
			if (provider !== "1password") return undefined
			const id = "aeblfdkhhhdcdjpifhhbdiojplfjncoa"
			return {
				id,
				setupPage: `chrome-extension://${id}/app/app.html#/page/welcome`,
				helpUrl: "https://support.1password.com/additional-browsers/",
			}
		},
		activate,
		badge: (id) => badges.get(id),
		buttonFace: (id) => faces.get(id),
		optionsPage: (id) => {
			const path = installed.find((each) => each.id === id && each.enabled)?.path
			const page = path ? manifestOptionsPage(manifestIn(path)) : null
			return page === null ? undefined : `chrome-extension://${id}/${page}`
		},
		changes: changes.stream,
		tabAdded: (page: Page, _window: HostWindow) => {
			tabs.add(page)
		},
		tabSelected: (page) => {
			selected = page
			host.runFork(readBadges())
		},
		tabRemoved: (page) => {
			tabs.delete(page)
			if (selected === page) selected = undefined
		},
		// Chrome's `contextMenus` items are its own menu's, which Bark's pages do not show.
		menuItems: () => [],
		popups: popups.stream,
		sidePanels: sidePanels.stream,
		sidePanelView: Option.some(sidePanelView),
	}
}
