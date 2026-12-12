/**
 * `chrome.sidePanel`, which neither Electron nor `electron-chrome-extensions` has, for a session's
 * extensions: what each one's panel shows (`side_panel.default_path`, then `setOptions`), whether its
 * toolbar button opens it (`setPanelBehavior`), and the calls that open and close it, which go to the
 * browser as `SidePanelRequest`s. Without Electron, so it is tested on its own: the extensions' preload
 * sends the calls (`side-panel-preload.ts`) and `ElectronEngine.ts` hands them here.
 *
 * As in Chrome, what an extension set outlasts a restart: an extension may set `openPanelOnActionClick` only
 * when it is installed, so the settings are saved (`savedSidePanels`) and read back when the session starts.
 *
 * Bark shares a panel across tabs. Options for one tab (`tabId`) are taken
 * and left out, and `open` and `close` take a window or a tab and act on the one window.
 */
import type { SidePanelMethod } from "@bark/protocol/channels"
import { Match, Option, Schema } from "effect"
import { SidePanelRequest } from "@bark/engine"

const Manifest = Schema.Struct({
	permissions: Schema.optionalKey(Schema.Array(Schema.Unknown)),
	side_panel: Schema.optionalKey(Schema.Struct({ default_path: Schema.optionalKey(Schema.String) })),
})
const decodeManifest = Schema.decodeUnknownOption(Manifest)

const PanelBehavior = Schema.Struct({ openPanelOnActionClick: Schema.optionalKey(Schema.Boolean) })
const decodeBehavior = Schema.decodeUnknownOption(PanelBehavior)
const PanelOptions = Schema.Struct({
	tabId: Schema.optionalKey(Schema.Int),
	path: Schema.optionalKey(Schema.String),
	enabled: Schema.optionalKey(Schema.Boolean),
})
const decodeOptions = Schema.decodeUnknownOption(PanelOptions)
const OpenOptions = Schema.Struct({
	windowId: Schema.optionalKey(Schema.Int),
	tabId: Schema.optionalKey(Schema.Int),
})
const decodeOpenOptions = Schema.decodeUnknownOption(OpenOptions)

/** What an extension's panel shows, and whether its toolbar button opens it. */
const PanelSettings = Schema.Struct({
	/** Its page, relative to the extension's root; none until the manifest or `setOptions` gives one. */
	path: Schema.optionalKey(Schema.String),
	enabled: Schema.Boolean,
	/** Whether its toolbar button opens it; none until the extension says (`setPanelBehavior`). */
	openOnActionClick: Schema.optionalKey(Schema.Boolean),
})
type PanelSettings = typeof PanelSettings.Type

const SavedSidePanelsJson = Schema.fromJsonString(Schema.Record(Schema.String, PanelSettings))
const decodeSaved = Schema.decodeUnknownOption(SavedSidePanelsJson)

/** The settings of a session's side panels, by extension id, as `side-panels.json` in its storage. */
export const savedSidePanels = {
	name: "side-panels.json",
	read: (text: string | undefined): ReadonlyMap<string, PanelSettings> =>
		new Map(Object.entries(Option.getOrElse(decodeSaved(text), () => ({})))),
	write: (settings: ReadonlyMap<string, PanelSettings>): string =>
		Schema.encodeSync(SavedSidePanelsJson)(Object.fromEntries(settings)),
}

/** Whether a manifest asks for `chrome.sidePanel`, as Chrome gives it only then. */
export const hasSidePanelPermission = (manifest: unknown): boolean =>
	Option.match(decodeManifest(manifest), {
		onNone: () => false,
		onSome: ({ permissions }) => permissions?.includes("sidePanel") === true,
	})

/** The page `side_panel.default_path` names, if the manifest names one. */
export const defaultPanelPath = (manifest: unknown): string | undefined =>
	Option.getOrUndefined(decodeManifest(manifest))?.side_panel?.default_path

/** A path within the extension as its whole URL; one that leaves the extension's root is refused. */
export const panelUrl = (extension: string, path: string): string | undefined => {
	const url = URL.parse(path, `chrome-extension://${extension}/`)
	return url?.href.startsWith(`chrome-extension://${extension}/`) ? url.href : undefined
}

/** A call the extension made wrongly, which its promise rejects with, as Chrome's would. */
const refuse = (message: string): never => {
	throw new Error(message)
}

/** A settings' `path`, left out when there is none. */
const withPath = (path: string | undefined): { readonly path?: string } =>
	path === undefined ? {} : { path }

const decodedOr = <A>(decoded: Option.Option<A>, method: string): A =>
	Option.getOrElse(decoded, () => refuse(`Invalid argument for sidePanel.${method}`))

/**
 * A session's side panels. `manifestOf` reads an extension's manifest, or none for an extension the
 * session does not have; `request` tells the browser what to do with a panel. They start from `saved`, and
 * `save` is given every extension's settings each time one changes.
 */
export const makeSidePanels = (options: {
	// BOUNDARY: the extension's own `manifest.json`, decoded here.
	readonly manifestOf: (extension: string) => unknown
	readonly request: (request: SidePanelRequest) => void
	readonly saved?: ReadonlyMap<string, PanelSettings>
	readonly save?: (settings: ReadonlyMap<string, PanelSettings>) => void
}) => {
	const settings = new Map<string, PanelSettings>(options.saved)
	const set = (extension: string, next: PanelSettings) => {
		settings.set(extension, next)
		options.save?.(settings)
	}

	const settingsOf = (extension: string): PanelSettings => settings.get(extension) ?? { enabled: true }

	// The manifest can change on update. Persist only an explicit setOptions override.
	const pathOf = (extension: string) =>
		settingsOf(extension).path ?? defaultPanelPath(options.manifestOf(extension))

	/** The page the extension's panel shows, if it has one and it is enabled. */
	const shownUrl = (extension: string): string | undefined => {
		const { enabled } = settingsOf(extension)
		const path = pathOf(extension)
		return path === undefined || !enabled ? undefined : panelUrl(extension, path)
	}

	/**
	 * Answers the extension's `chrome.sidePanel.<method>(argument)`. Throws with why a call is refused, for
	 * its promise to reject with.
	 */
	const call = (
		extension: string,
		method: SidePanelMethod,
		// BOUNDARY: the argument is whatever the extension passed; each method decodes its own.
		argument: unknown,
	): unknown => {
		if (!hasSidePanelPermission(options.manifestOf(extension)))
			return refuse(`${extension} lacks the sidePanel permission`)
		const current = settingsOf(extension)
		return Match.value(method).pipe(
			Match.when("setPanelBehavior", () => {
				const { openPanelOnActionClick } = decodedOr(decodeBehavior(argument), method)
				if (openPanelOnActionClick !== undefined)
					set(extension, { ...current, openOnActionClick: openPanelOnActionClick })
				return undefined
			}),
			Match.when("getPanelBehavior", () => ({
				openPanelOnActionClick: current.openOnActionClick ?? false,
			})),
			Match.when("setOptions", () => {
				const { tabId, path, enabled } = decodedOr(decodeOptions(argument), method)
				// A panel of one tab's own is not kept: every tab shows the extension's one panel.
				if (tabId !== undefined) return undefined
				if (path !== undefined && panelUrl(extension, path) === undefined)
					return refuse(`Invalid side panel path: ${path}`)
				const next = {
					...current,
					...withPath(path ?? current.path),
					enabled: enabled ?? current.enabled,
				}
				set(extension, next)
				const url = shownUrl(extension)
				if (url === undefined) options.request(SidePanelRequest.Close({ extension }))
				else if (next.path !== current.path)
					options.request(SidePanelRequest.Navigate({ extension, url }))
				return undefined
			}),
			Match.when("getOptions", () => ({ path: pathOf(extension), enabled: current.enabled })),
			Match.when("open", () => {
				const { windowId, tabId } = decodedOr(decodeOpenOptions(argument ?? {}), method)
				if (windowId === undefined && tabId === undefined)
					return refuse("sidePanel.open needs a windowId or a tabId")
				const url = shownUrl(extension)
				if (url === undefined) return refuse(`No active side panel for ${extension}`)
				options.request(SidePanelRequest.Open({ extension, url }))
				return undefined
			}),
			Match.when("close", () => {
				options.request(SidePanelRequest.Close({ extension }))
				return undefined
			}),
			Match.when("getLayout", () => ({ side: "right" })),
			Match.exhaustive,
		)
	}

	/**
	 * The extension's toolbar button was clicked, and it has no popup: when it opens its panel on that, the
	 * panel opens (or closes), and `true` says the click was taken, so `action.onClicked` does not fire, as
	 * in Chrome. `listening` says whether the extension listens to `action.onClicked`.
	 *
	 * An extension that never said whether its button opens its panel, and does not listen to the click,
	 * gets its panel too, where Chrome's button would do nothing: Electron fires neither
	 * `runtime.onInstalled` nor `runtime.onStartup`, where extensions call `setPanelBehavior`.
	 */
	const clicked = (extension: string, listening: boolean): boolean => {
		if (!hasSidePanelPermission(options.manifestOf(extension))) return false
		const url = shownUrl(extension)
		const opens = settingsOf(extension).openOnActionClick ?? !listening
		if (!opens || url === undefined) return false
		options.request(SidePanelRequest.Toggle({ extension, url }))
		return true
	}

	return { call, clicked }
}
