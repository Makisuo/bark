/**
 * The views of one application lifetime on a portable host, whoever draws them. The host's (`HostViews`)
 * are its windows' ids and the UI's own views, on the line to the chrome (`ChromeTransport`); each engine's
 * (`PortableViews`) are its pages, on its own line (`PageTransport`). Every id comes from the host's one
 * count, so no page of one engine has the id of another's, of a window or of the UI's.
 */
import { Context, Effect, Layer } from "effect"
import type { PageMessage, View, UiRole } from "@bark/engine"
import { ChromeTransport, events, type Event, PageTransport, RequestFailed } from "./transport.ts"
import { makeView, type ViewHost } from "./view.ts"
import type { SiteZooms } from "../../content/zoom.ts"

/** Where the platform keeps what it keeps, and how it counts its ids. */
export interface PortableHostDefinition {
	readonly root: string
	/**
	 * Whether a profile's persistent session keeps its website data on disk; otherwise every session's data
	 * is in memory, gone when the app quits.
	 */
	readonly persistent: boolean
	/**
	 * Whether an engine whose stores are all under `root` (`EngineHooks.storesUnderRoot`) keeps them on disk
	 * even so: for a run in a folder that goes with it, whose profiles are then as a person's are.
	 */
	readonly persistentUnderRoot?: boolean
	/** Which way ids count: two platforms on one host count apart. */
	readonly idStep: 1 | -1
}

export class PortableHost extends Context.Service<PortableHost, PortableHostDefinition>()(
	"bark/engine/portable/PortableHost",
) {}

/** A view and how the platform reaches it. */
type ViewEntry = ReturnType<typeof makeView>

/** The events that are no view's, though they carry an id: each is heard by the service it is for. */
const NOT_A_VIEWS: ReadonlySet<Event["_tag"]> = new Set([
	"Download",
	"DownloadProgress",
	"DownloadDone",
	"SignIn",
	"Certificate",
	"ClientCertificate",
	"External",
	"Permission",
	"Navigating",
	"CookiesChanged",
	"Resigned",
	"Resource",
])

/** A view's own event: one with its id that the view hears. */
export const isViewEvent = (event: Event) => !NOT_A_VIEWS.has(event._tag)

/** What the pages say to the browser, on each channel. */
type Messages = ReturnType<typeof events<{ channel: string; message: PageMessage }>>

export interface HostViewsDefinition {
	/** The next id, of a window, a UI view or any engine's page. */
	readonly nextId: () => number
	/** A view of the browser's own UI, with its role, drawn by the chrome. */
	readonly createUi: (role: UiRole) => View
	/** A UI view, by its id. */
	readonly entry: (id: number) => ViewEntry | undefined
	/** What the pages of every engine say to the browser, on each channel. */
	readonly messages: Messages
}

/** The host's views: its ids, and the UI's views on its chrome. Closing it closes them and the chrome. */
export class HostViews extends Context.Service<HostViews, HostViewsDefinition>()(
	"bark/engine/portable/HostViews",
) {
	static readonly layer = Layer.effect(
		HostViews,
		Effect.gen(function* () {
			const { idStep } = yield* PortableHost
			const chrome = yield* ChromeTransport
			const views = new Map<number, ViewEntry>()
			const messages: Messages = events()
			/** The UI's views are drawn by the chrome, keep nothing as they close, and are driven by nobody. */
			const uiHost: ViewHost = {
				send: chrome.send,
				uiDevTools: chrome.uiDevTools,
				request: () =>
					Effect.fail(new RequestFailed({ cause: "UI surfaces cannot run page requests" })),
			}
			let next = 0
			const nextId = () => (next += idStep)
			const stop = chrome.listen((event) => {
				if (isViewEvent(event)) views.get(event.id)?.receive(event)
			})
			yield* Effect.addFinalizer(() =>
				Effect.sync(() => {
					stop()
					for (const { view } of views.values()) view.page.close()
					chrome.quit()
				}),
			)
			return HostViews.of({
				nextId,
				createUi: (role) => {
					const id = nextId()
					const entry = makeView(
						uiHost,
						id,
						null,
						(channel, message) => messages.emit({ channel, message }),
						() => views.delete(id),
					)
					views.set(id, entry)
					chrome.send({ op: "createUi", id, role })
					return entry.view
				},
				entry: (id) => views.get(id),
				messages,
			})
		}),
	)
}

export interface PortableViewsDefinition {
	/** A new page in `profile`'s session, kept in `store` and sized by `zooms`. `forget` is told as it closes. */
	readonly create: (
		profile: string,
		options?: {
			readonly store?: string | null
			readonly extensionTab?: boolean
			readonly extensionPopup?: { extension: string; page: number }
			/** A script the page runs before each document's own, and whether it is no tab (`create`). */
			readonly script?: string
			readonly popup?: boolean
			readonly zooms?: SiteZooms
			readonly forget?: () => void
		},
	) => View
	readonly entry: (id: number) => ViewEntry | undefined
	readonly entries: () => IterableIterator<readonly [number, ViewEntry]>
	/** The profile of a page. */
	readonly profileOf: (id: number) => string | undefined
}

/**
 * One engine's pages, on its own line (`PageTransport`), with ids from the host's count, and what they say
 * to the browser said through the host's `messages`. Every engine's are made the same way. Closing it
 * closes its pages, and leaves the process to the host.
 */
export class PortableViews extends Context.Service<PortableViews, PortableViewsDefinition>()(
	"bark/engine/portable/PortableViews",
) {
	static readonly layer = Layer.effect(
		PortableViews,
		Effect.gen(function* () {
			const host = yield* HostViews
			const pageLine = yield* PageTransport
			const pages = new Map<number, ViewEntry>()
			const profiles = new Map<number, string>()
			const stop = pageLine.listen((event) => {
				if (isViewEvent(event)) pages.get(event.id)?.receive(event)
			})
			yield* Effect.addFinalizer(() =>
				Effect.sync(() => {
					stop()
					for (const { view } of pages.values()) view.page.close()
					pageLine.quit()
				}),
			)
			return PortableViews.of({
				create: (profile, options = {}) => {
					const id = host.nextId()
					const entry = makeView(
						pageLine,
						id,
						profile,
						(channel, message) => host.messages.emit({ channel, message }),
						() => {
							pages.delete(id)
							profiles.delete(id)
							options.forget?.()
						},
						options.zooms,
					)
					pages.set(id, entry)
					profiles.set(id, profile)
					pageLine.send({
						op: "create",
						id,
						profile,
						store: options.store ?? null,
						...(options.extensionTab && { extensionTab: true }),
						...(options.extensionPopup && { extensionPopup: options.extensionPopup }),
						...(options.script !== undefined && { script: options.script }),
						...(options.popup === true && { popup: true }),
					})
					return entry.view
				},
				entry: (id) => pages.get(id),
				entries: () => pages.entries(),
				profileOf: (id) => profiles.get(id),
			})
		}),
	)
}
