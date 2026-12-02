/**
 * Extensions' toolbar popups, for agents. A popup is a window of its own that electron-chrome-extensions
 * opens when an extension's button is clicked. Agents open one with `extension_popup`, as the button
 * would, and then read and act on it through the page requests: its id is its WebContents id, like a
 * tab's, so it cannot be mistaken for one.
 *
 * The library closes a popup when it loses focus to another of the app's windows. An agent's popup is
 * held open instead, until the agent closes it, leaves it alone long enough or the user presses Stop.
 */
import { type ExtensionPopup, ControlError, type ControlErrorReason } from "@bark/control"
import { CONTENT_INSET, TabId } from "@bark/protocol"
import { Effect, Schema } from "effect"
import { BrowserWindow, session } from "electron"
import { ElectronChromeExtensions } from "electron-chrome-extensions"
import type { Browser } from "../browser.ts"

/** How long an extension has to open its popup, and the popup to load. */
const OPEN_TIMEOUT_MS = 5_000
/** The point the popup hangs from: a button's size, at the top right of the tab. */
const ANCHOR_SIZE = 32

const fail = (reason: ControlErrorReason, message: string) => new ControlError({ reason, message })

/** What the library's `browser-action-popup-created` event carries that Bark uses. */
const CreatedPopup = Schema.Struct({
	extensionId: Schema.String,
	browserWindow: Schema.instanceOf(BrowserWindow),
})
const decodeCreatedPopup = Schema.decodeUnknownOption(CreatedPopup)

interface OpenPopup {
	readonly extension: string
	readonly window: Electron.BrowserWindow
	readonly session: Electron.Session
	/** Whether an agent holds it open; see `hold`. */
	held: boolean
}

export interface Popups {
	readonly contentsOf: (id: TabId) => Electron.WebContents | undefined
	readonly list: () => ReadonlyArray<ExtensionPopup>
	/** Opens the extension's popup over the active tab, or gives the one already open. */
	readonly open: (extension: string) => Effect.Effect<ExtensionPopup, ControlError>
	readonly close: (id: TabId) => void
	/** Keeps the popup open when it loses focus, while an agent works in it. */
	readonly hold: (id: TabId) => void
}

export const makePopups = (browser: Browser["Service"]): Popups => {
	const popups = new Map<TabId, OpenPopup>()
	const watched = new Set<string>()

	/**
	 * Follows the popups of a profile's extensions, including those the user opens from the toolbar, so an
	 * agent can find them too. Each profile's extensions host is followed once it has been on screen.
	 */
	const watch = (partition: string) => {
		if (watched.has(partition)) return
		const profileSession = session.fromPartition(partition)
		const extensions = ElectronChromeExtensions.fromSession(profileSession)
		if (extensions === undefined) return
		watched.add(partition)
		// BOUNDARY: the library's event hands over its popup untyped; only what Bark uses is decoded.
		extensions.on("browser-action-popup-created", (popup: unknown) => {
			const created = decodeCreatedPopup(popup)
			if (created._tag === "None") return
			const { extensionId, browserWindow } = created.value
			if (browserWindow.isDestroyed()) return
			// `p` and its page's id: tab ids are plain numbers, and the two must never be confused.
			const id = TabId.make(`p${browserWindow.webContents.id}`)
			popups.set(id, {
				extension: extensionId,
				window: browserWindow,
				session: profileSession,
				held: false,
			})
			browserWindow.webContents.once("destroyed", () => popups.delete(id))
		})
	}
	watch(browser.state().partition)
	browser.onChange(() => watch(browser.state().partition))

	const live = (id: TabId) => {
		const popup = popups.get(id)
		return popup === undefined || popup.window.isDestroyed() ? undefined : popup
	}

	const describe = (id: TabId, popup: OpenPopup): ExtensionPopup => ({
		tab: id,
		extension: popup.extension,
		name: popup.session.extensions.getExtension(popup.extension)?.name ?? popup.extension,
		url: popup.window.webContents.getURL(),
		title: popup.window.webContents.getTitle(),
	})

	const find = (extension: string, partition: string) =>
		[...popups].find(
			([id, popup]) =>
				live(id) !== undefined &&
				popup.extension === extension &&
				popup.session === session.fromPartition(partition),
		)

	const hold = (id: TabId) => {
		const popup = live(id)
		if (popup === undefined || popup.held) return
		popup.held = true
		// The library's only listener here closes the popup; with it gone, the popup stays when the user or
		// the agent's own work moves focus elsewhere.
		popup.window.removeAllListeners("blur")
	}

	/** Clicks the extension's toolbar button through the UI, as `<browser-action-list>` does. */
	const activate = (partition: string, extension: string) =>
		Effect.tryPromise({
			try: () => {
				const { width } = browser.window.getContentBounds()
				const details = {
					eventType: "click",
					extensionId: extension,
					tabId: -1,
					anchorRect: {
						x: width - CONTENT_INSET - ANCHOR_SIZE,
						y: CONTENT_INSET,
						width: ANCHOR_SIZE,
						height: ANCHOR_SIZE,
					},
				}
				return browser.uiContents.executeJavaScript(
					`window.browserAction.activate(${JSON.stringify(partition)}, ${JSON.stringify(details)})`,
				)
			},
			catch: (error) => fail("PageError", `Could not click ${extension}'s button: ${String(error)}`),
		})

	/** Waits for the popup to open and load, as far as `OPEN_TIMEOUT_MS`. */
	const opened = (extension: string, partition: string) =>
		Effect.gen(function* () {
			const started = Date.now()
			while (Date.now() - started < OPEN_TIMEOUT_MS) {
				const found = find(extension, partition)
				if (found !== undefined && !found[1].window.webContents.isLoading()) return found
				yield* Effect.sleep(50)
			}
			const found = find(extension, partition)
			if (found !== undefined) return found
			return yield* fail(
				"NotAvailable",
				`No popup opened for ${extension}: an extension without one hears its button clicked instead`,
			)
		})

	return {
		contentsOf: (id) => live(id)?.window.webContents,
		list: () =>
			[...popups].filter(([id]) => live(id) !== undefined).map(([id, popup]) => describe(id, popup)),
		open: (extension) =>
			Effect.gen(function* () {
				const state = browser.state()
				if (!state.extensions.some((each) => each.id === extension))
					return yield* fail("NotAvailable", `No extension ${extension}`)
				if (state.activeTabId === null) return yield* fail("NoSuchTab", "No tab is open")
				watch(state.partition)
				// Clicking the button of a popup that is open closes it, so the open one is given instead.
				const known = find(extension, state.partition)
				if (known === undefined) yield* activate(state.partition, extension)
				const [id, popup] = known ?? (yield* opened(extension, state.partition))
				hold(id)
				return describe(id, popup)
			}),
		close: (id) => {
			const popup = live(id)
			popups.delete(id)
			if (popup !== undefined) popup.window.close()
		},
		hold,
	}
}
