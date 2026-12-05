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
import { Effect, Stream } from "effect"
import type { Browser } from "../browser.ts"
import {
	type ExtensionPopup as EnginePopup,
	forEachEvent,
	type Page,
	type Session,
} from "../engine/Engine.ts"

/** How long an extension has to open its popup, and the popup to load. */
const OPEN_TIMEOUT_MS = 5_000
/** The point the popup hangs from: a button's size, at the top right of the tab. */
const ANCHOR_SIZE = 32

const fail = (reason: ControlErrorReason, message: string) => new ControlError({ reason, message })

interface OpenPopup {
	readonly popup: EnginePopup
	readonly session: Session
	/** Whether an agent holds it open; see `hold`. */
	held: boolean
}

export interface Popups {
	readonly contentsOf: (id: TabId) => Page | undefined
	readonly list: () => ReadonlyArray<ExtensionPopup>
	/** Opens the extension's popup over the active tab, or gives the one already open. */
	readonly open: (extension: string) => Effect.Effect<ExtensionPopup, ControlError>
	readonly close: (id: TabId) => void
	/** Keeps the popup open when it loses focus, while an agent works in it. */
	readonly hold: (id: TabId) => void
}

export const makePopups = (
	browser: Browser["Service"],
	/** Runs what follows each profile's popups, with the control server's services. */
	runFork: (effect: Effect.Effect<void>) => void,
): Popups => {
	const popups = new Map<TabId, OpenPopup>()
	const watched = new Set<Session>()

	/**
	 * Follows the popups of a profile's extensions, including those the user opens from the toolbar, so an
	 * agent can find them too. Each profile's extensions are followed once it has been on screen.
	 */
	const watch = (session: Session) => {
		if (watched.has(session)) return
		watched.add(session)
		runFork(
			forEachEvent(
				session.extensions.popups,
				(popup) =>
					Effect.sync(() => {
						// `p` and its page's id: tab ids are plain numbers, and the two must never be confused.
						const id = TabId.make(`p${popup.page.id}`)
						popups.set(id, { popup, session, held: false })
						runFork(
							Stream.runDrain(popup.page.events).pipe(
								Effect.ensuring(Effect.sync(() => popups.delete(id))),
							),
						)
					}),
				"An extension popup",
			),
		)
	}
	watch(browser.session())
	browser.onChange(() => watch(browser.session()))

	const live = (id: TabId) => {
		const popup = popups.get(id)
		return popup === undefined || !popup.popup.isOpen() ? undefined : popup
	}

	const describe = (id: TabId, { popup, session }: OpenPopup): ExtensionPopup => ({
		tab: id,
		extension: popup.extension,
		name: session.extensions.list().find((each) => each.id === popup.extension)?.name ?? popup.extension,
		url: popup.page.url(),
		title: popup.page.title(),
	})

	const find = (extension: string, session: Session) =>
		[...popups].find(
			([id, popup]) =>
				live(id) !== undefined && popup.popup.extension === extension && popup.session === session,
		)

	const hold = (id: TabId) => {
		const popup = live(id)
		if (popup === undefined || popup.held) return
		popup.held = true
		popup.popup.hold()
	}

	/** Clicks the extension's toolbar button through the UI, as `<browser-action-list>` does. */
	const activate = (partition: string, extension: string) => {
		const { width } = browser.window.contentSize()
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
		return browser.uiPage
			.run(`window.browserAction.activate(${JSON.stringify(partition)}, ${JSON.stringify(details)})`)
			.pipe(
				Effect.mapError(({ cause }) =>
					fail("PageError", `Could not click ${extension}'s button: ${String(cause)}`),
				),
			)
	}

	/** Waits for the popup to open and load, as far as `OPEN_TIMEOUT_MS`. */
	const opened = (extension: string, session: Session) =>
		Effect.gen(function* () {
			const started = Date.now()
			while (Date.now() - started < OPEN_TIMEOUT_MS) {
				const found = find(extension, session)
				if (found !== undefined && !found[1].popup.page.isLoading()) return found
				yield* Effect.sleep(50)
			}
			const found = find(extension, session)
			if (found !== undefined) return found
			return yield* fail(
				"NotAvailable",
				`No popup opened for ${extension}: an extension without one hears its button clicked instead`,
			)
		})

	return {
		contentsOf: (id) => live(id)?.popup.page,
		list: () =>
			[...popups].filter(([id]) => live(id) !== undefined).map(([id, popup]) => describe(id, popup)),
		open: (extension) =>
			Effect.gen(function* () {
				const state = browser.agentState()
				if (!state.extensions.some((each) => each.id === extension))
					return yield* fail("NotAvailable", `No extension ${extension}`)
				if (state.activeTabId === null) return yield* fail("NoSuchTab", "No tab is open")
				const session = browser.session()
				watch(session)
				// Clicking the button of a popup that is open closes it, so the open one is given instead.
				const known = find(extension, session)
				if (known === undefined) yield* activate(state.partition, extension)
				const [id, popup] = known ?? (yield* opened(extension, session))
				hold(id)
				return describe(id, popup)
			}),
		close: (id) => {
			const popup = live(id)
			popups.delete(id)
			if (popup !== undefined) popup.popup.close()
		},
		hold,
	}
}
