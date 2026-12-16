/**
 * The model fuzzer's run of one sequence: the real browser (`Browser`) over the memory engines, Chromium's
 * and WebKit's side by side as the Rune host has them (`Hybrid`), with the app's and the overlay's
 * documents mounted in a Play. Each step does what a person, a page or the host does, through the same
 * paths (the window's shortcuts, the UI's documents, the engines' events), and then every invariant is
 * checked. The first one broken stops the run with the step and what was wrong (`InvariantBroken`).
 */
import { BrowserState, type Rect, type TabId } from "@bark/protocol"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator, type TestHost } from "@effect/ui/testing"
import { Cause, Data, Effect, Layer, Logger, Match, Schema } from "effect"
import { TestClock } from "effect/testing"
import { memoryBrowser, volatileProfiles } from "../../../shell/src/engine/portable/test-browser.ts"
import type { memoryEngine } from "../../../shell/src/engine/portable/memory.ts"
import type { Command } from "../../../shell/src/engine/portable/transport.ts"
import { publish, publishUntil, withBrowserPlay } from "../test-browser-play.ts"
import { type Action, describe, type Host } from "./actions.ts"

type Memory = ReturnType<typeof memoryEngine>
type CookieDetails = NonNullable<ReturnType<Memory["jars"]["get"]>>[number]

/** An invariant that did not hold after step `step` (0-based) of the sequence. */
class InvariantBroken extends Data.TaggedError("InvariantBroken")<{
	readonly step: number
	readonly action: string
	readonly message: string
}> {}

const field = HtmlLocator.role("combobox", { name: "Search or enter URL" })

/** A key no one in the document listens for goes nowhere, as in a browser; any other failure stands. */
const unheard = <E>(cause: Cause.Cause<E>) =>
	Cause.pretty(cause).includes("nothing listens") ? Effect.void : Effect.failCause(cause)

/** The overlays Escape closes when it reaches the overlay's document. */
const CLOSES_ON_ESCAPE: ReadonlySet<string> = new Set([
	"Palette",
	"NewMenu",
	"SiteControls",
	"Settings",
	"Peek",
	"Menu",
	"EditProfile",
	"Find",
])

/** Where the window's content is, as the memory host sizes it. */
const anchorOf = (kind: "Button" | "Empty" | "Corner", width: number): Rect =>
	Match.value(kind).pipe(
		Match.when("Button", () => ({ x: 20, y: 600, width: 28, height: 28 })),
		Match.when("Empty", () => ({ x: 0, y: 0, width: 0, height: 0 })),
		Match.when("Corner", () => ({ x: width - 36, y: 8, width: 28, height: 28 })),
		Match.exhaustive,
	)

const cookie = (host: Host, name: string, value: string): CookieDetails => ({
	url: "https://" + host + "/",
	name,
	value,
	domain: host,
	path: "/",
	secure: true,
	httpOnly: true,
	sameSite: "lax",
	expirationDate: Date.now() / 1000 + 86_400,
})

/** A sign-in made in one engine is named for it, so the engines never both change one cookie. */
const cookieName = (engine: "Chromium" | "WebKit", name: string) =>
	(engine === "Chromium" ? "cr_" : "wk_") + name

/**
 * Runs `actions` in a fresh browser and checks the invariants after each. Fails with `InvariantBroken`, or
 * with whatever else went wrong (a step that threw, the Play's settle, the browser's shutdown).
 */
export const runModel = (actions: ReadonlyArray<Action>) => {
	/** What the browser logged at Error level or worse, which no run should. */
	const errors: Array<string> = []
	const logger = Logger.make(({ logLevel, message, cause }) => {
		if (logLevel !== "Error" && logLevel !== "Fatal") return
		errors.push(String(message) + " " + Cause.pretty(cause))
	})
	return withBrowserPlay(
		({ app, play, memory, chromium }, browser) =>
			Effect.gen(function* () {
				/** Every command to either engine, in the order the shell sent them. */
				const sent: Array<readonly [Memory, Command]> = []
				for (const engine of [memory, chromium]) {
					for (const command of engine.commands) sent.push([engine, command])
					const push = engine.commands.push.bind(engine.commands)
					engine.commands.push = (...commands) => {
						for (const command of commands) sent.push([engine, command])
						return push(...commands)
					}
				}
				const windowId = memory.commands.find((each) => each.op === "window")?.id
				const overlayView = memory.commands.find(
					(each) => each.op === "ui" && each.query.view === "overlay",
				)?.id
				const shellView = memory.commands.find(
					(each) => each.op === "ui" && each.query.view === undefined,
				)?.id
				if (windowId === undefined || overlayView === undefined || shellView === undefined)
					return yield* Effect.die(new Error("The browser made no window or UI views"))
				/** The engine whose page `id` is. */
				const ownerOf = (id: number) => (chromium.live.has(id) ? chromium : memory)
				let serial = 0
				let pages = 0
				const urlOf = (host: Host) => "https://" + host + "/" + ++pages
				const profile = () => browser.session().profile
				const tabs = () => browser.state().tabs
				const tabAt = (index: number) => {
					const all = tabs()
					return all.length === 0 ? undefined : all[index % all.length]
				}
				const pageOf = (id: TabId | null) => (id === null ? undefined : browser.contentsOf(id))
				/** The page the person sees in front: Peek's while it shows, or the active tab's. */
				const peekPage = () => {
					const peek = browser.state().peek
					return peek
						? browser.window.views().find((view) => view.page.url() === peek.url)?.page
						: undefined
				}
				const frontPage = () => peekPage() ?? pageOf(browser.activeTabId())
				/** Whether the last step pressed Escape in Peek's page. */
				let escapedInPeek = false
				const jar = (engine: "Chromium" | "WebKit") =>
					(engine === "Chromium" ? chromium : memory).jars
				/** Hosts a WebKit page has gone to, or a tab opened on: the store has synced them before. */
				const contacted = new Set<string>()
				/** Cookies the step expects in WebKit's jar, checked once its navigation is let go. */
				let expectedInWebKit: Array<readonly [string, string | undefined]> = []
				/** Whether the last step closed the overlay with the keyboard in it. */
				let closedOverlay = false

				/**
				 * A key or a press in the overlay's document. One no handler turns into a message is ignored, as a
				 * browser ignores it, which the Play has acknowledged; one nobody listens for goes nowhere.
				 */
				const interact = <E>(step: Effect.Effect<void, E>) =>
					step.pipe(
						Effect.catchCause(unheard),
						Effect.andThen(Effect.exit(play.expectIgnored())),
						Effect.asVoid,
					)
				const settle = Effect.gen(function* () {
					yield* publish
					yield* publish
				})
				const perform = (action: Action): Effect.Effect<void, unknown, TestHost.TestHost> =>
					Match.valueTags(action, {
						OpenTab: ({ host, zone, activate }) =>
							Effect.sync(() => {
								contacted.add(host)
								browser.openTab(urlOf(host), activate, zone)
							}),
						CloseTab: ({ index }) =>
							Effect.sync(() => {
								const tab = tabAt(index)
								if (tab) browser.run({ _tag: "CloseTab", id: tab.id })
							}),
						SelectTab: ({ index }) =>
							Effect.sync(() => {
								const tab = tabAt(index)
								if (tab) browser.run({ _tag: "SelectTab", id: tab.id })
							}),
						MoveTab: ({ index, zone, to }) =>
							Effect.sync(() => {
								const tab = tabAt(index)
								if (tab) browser.run({ _tag: "MoveTab", id: tab.id, zone, index: to })
							}),
						Navigate: ({ index, host }) =>
							Effect.gen(function* () {
								const tab = tabAt(index)
								const page = tab && browser.contentsOf(tab.id)
								if (!page) return
								const url = urlOf(host)
								const engine = ownerOf(page.id)
								if (engine === memory) {
									// WebKit asks before it goes, and waits for the site's cookies from the store.
									const first = !contacted.has(host)
									const chromiumCookies = (chromium.jars.get(profile()) ?? []).filter(
										(each) => each.domain === host && each.name.startsWith("cr_"),
									)
									const asked = ++serial
									memory.emit({ _tag: "Navigating", id: page.id, serial: asked, url })
									for (let tries = 0; tries < 10; tries++) {
										if (
											memory.commands.some(
												(each) => each.op === "navigating" && each.serial === asked,
											)
										)
											break
										yield* publish
									}
									if (
										!memory.commands.some(
											(each) => each.op === "navigating" && each.serial === asked,
										)
									)
										return yield* Effect.fail(
											"WebKit's navigation to " + url + " was never let go",
										)
									if (first)
										expectedInWebKit = [
											...new Set([
												...chromiumCookies.map((each) => each.name),
												...(memory.jars.get(profile()) ?? [])
													.filter(
														(each) =>
															each.domain === host &&
															each.name.startsWith("cr_"),
													)
													.map((each) => each.name),
											]),
										].map((name) => [
											host + " " + name,
											chromiumCookies.find((each) => each.name === name)?.value,
										])
								}
								contacted.add(host)
								page.load(url)
							}),
						Shortcut: ({ key }) =>
							Effect.sync(() => memory.emit({ _tag: "Shortcut", id: windowId, key })),
						History: ({ back }) =>
							Effect.sync(() => browser.runUserAction(back ? "GoBack" : "GoForward", "Ui")),
						OpenPalette: () => Effect.sync(() => browser.runUserAction("NewTab", "Ui")),
						Type: ({ text }) =>
							browser.state().overlay?._tag === "Palette"
								? interact(play.type(field, text))
								: Effect.void,
						Enter: () =>
							browser.state().overlay?._tag === "Palette"
								? interact(play.keydown(field, "Enter"))
								: interact(play.keydown("document", "Enter")),
						Escape: () =>
							Effect.gen(function* () {
								const overlay = browser.state().overlay
								if (overlay === null) {
									const page = frontPage()
									if (page)
										ownerOf(page.id).emit({ _tag: "KeyDown", id: page.id, key: "Escape" })
									return
								}
								if (overlay._tag === "Palette")
									return yield* interact(play.keydown(field, "Escape"))
								if (overlay._tag === "Peek") {
									// Peek's page has the keyboard: the page hears Escape.
									const page = frontPage()
									if (page)
										ownerOf(page.id).emit({ _tag: "KeyDown", id: page.id, key: "Escape" })
									return
								}
								yield* interact(play.keydown("document", "Escape"))
							}),
						PageEscape: () =>
							Effect.sync(() => {
								const page = frontPage()
								escapedInPeek = page !== undefined && page === peekPage()
								if (page)
									ownerOf(page.id).emit({ _tag: "KeyDown", id: page.id, key: "Escape" })
							}),
						OpenNewMenu: ({ anchor }) =>
							Effect.sync(() =>
								browser.run({
									_tag: "ShowNewMenu",
									anchor: anchorOf(anchor, browser.window.contentSize().width),
								}),
							),
						OpenSiteControls: ({ anchor }) =>
							Effect.sync(() =>
								browser.run({
									_tag: "OpenSiteControls",
									anchor: anchorOf(anchor, browser.window.contentSize().width),
								}),
							),
						OpenMenu: ({ index, fromSite }) =>
							Effect.sync(() => {
								if (fromSite) return browser.run({ _tag: "ShowSiteMenu", x: 300, y: 40 })
								const tab = tabAt(index)
								if (tab) browser.run({ _tag: "ShowTabMenu", id: tab.id, x: 40, y: 200 })
							}),
						OpenSettings: () => Effect.sync(() => browser.runUserAction("ShowSettings", "Ui")),
						Find: () => Effect.sync(() => browser.runUserAction("FindInPage", "Ui")),
						PageLink: ({ host, disposition }) =>
							Effect.sync(() => {
								const page = pageOf(browser.activeTabId())
								if (!page) return
								contacted.add(host)
								ownerOf(page.id).emit({
									_tag: "Open",
									id: page.id,
									url: urlOf(host),
									disposition,
								})
							}),
						FocusPage: () =>
							Effect.sync(() => {
								const page = frontPage()
								if (page) ownerOf(page.id).emit({ _tag: "Focus", id: page.id })
							}),
						WindowKey: ({ active }) =>
							Effect.sync(() => memory.emit({ _tag: "Key", id: windowId, active })),
						Resign: () => Effect.sync(() => memory.emit({ _tag: "Resigned", id: 0 })),
						NewProfile: () =>
							Effect.gen(function* () {
								const before = browser.state().profiles.length
								browser.runUserAction("NewProfile", "Ui")
								// Its files are written outside the test's clock.
								yield* publishUntil(
									"the new profile",
									() => browser.state().profiles.length > before,
								)
							}),
						SwitchProfile: ({ index }) => Effect.sync(() => browser.selectProfileAt(index)),
						SwitchEngine: ({ site }) =>
							Effect.sync(() => {
								const page = pageOf(browser.activeTabId())
								const host = page && URL.parse(page.url())?.hostname
								if (host) contacted.add(host)
								browser.runUserAction(site ? "ToggleSiteEngine" : "OpenInOtherEngine", "Ui")
							}),
						SetCookie: ({ engine, host, name, value }) =>
							Effect.sync(() => {
								const named = cookieName(engine, name)
								const jars = jar(engine)
								const kept = (jars.get(profile()) ?? []).filter(
									(each) => !(each.domain === host && each.name === named),
								)
								jars.set(profile(), [...kept, cookie(host, named, value)])
								// WebKit's store observer says when its cookies change; Chromium says nothing.
								if (engine === "WebKit")
									memory.emit({ _tag: "CookiesChanged", id: 0, profile: profile() })
							}),
						DeleteCookie: ({ engine, host, name }) =>
							Effect.sync(() => {
								const named = cookieName(engine, name)
								const jars = jar(engine)
								jars.set(
									profile(),
									(jars.get(profile()) ?? []).filter(
										(each) => !(each.domain === host && each.name === named),
									),
								)
								if (engine === "WebKit")
									memory.emit({ _tag: "CookiesChanged", id: 0, profile: profile() })
							}),
						Crash: () =>
							Effect.sync(() => {
								const page = pageOf(browser.activeTabId())
								if (page)
									ownerOf(page.id).emit({ _tag: "Crash", id: page.id, reason: "crashed" })
							}),
						SplitView: () => Effect.sync(() => browser.runUserAction("SplitView", "Ui")),
						ReopenClosed: () => Effect.sync(() => browser.runUserAction("ReopenClosedTab", "Ui")),
						Wait: ({ ms }) => TestClock.adjust(ms),
					})

				/** The last command `pick` takes of those the shell sent, newest first. */
				const latest = <A>(pick: (command: Command) => A | undefined) => {
					for (const [, command] of sent.toReversed()) {
						const found = pick(command)
						if (found !== undefined) return found
					}
					return undefined
				}
				const lastVisible = (id: number) =>
					latest((command) =>
						command.op === "visible" && command.id === id ? command.value : undefined,
					)
				const lastBounds = (id: number) =>
					latest((command) =>
						command.op === "bounds" && command.id === id ? command.rect : undefined,
					)
				const lastFocus = () => latest((command) => (command.op === "focus" ? command.id : undefined))
				const stack = () =>
					latest((command) =>
						command.op === "stack" && command.id === windowId ? command.pages : undefined,
					) ?? []

				/** Each invariant: undefined when it holds, what is wrong when it does not. */
				const check = (action: Action, before: BrowserState): ReadonlyArray<string> => {
					const state = browser.state()
					const problems: Array<string> = []
					const fail = (message: string) => problems.push(message)
					const ids = state.tabs.map((tab) => tab.id)

					// One active tab, and it is one of the profile's.
					if (state.activeTabId !== null && !ids.includes(state.activeTabId))
						fail(
							"The active tab " + state.activeTabId + " is not among the tabs " + ids.join(","),
						)
					if (new Set(ids).size !== ids.length) fail("A tab is listed twice: " + ids.join(","))

					// The page in the window is the active tab's.
					const activeTab = state.tabs.find((tab) => tab.id === state.activeTabId)
					// A tab whose page crashed or failed shows the problem in its place, and a sleeping one its picture.
					const drawsPage =
						activeTab !== undefined && activeTab.problem === null && !activeTab.asleep
					const active = drawsPage ? pageOf(browser.activeTabId()) : undefined
					const shown = stack()
					const views = browser.window.views().map((view) => view.page.id)
					if (active && !active.isDestroyed()) {
						if (!views.includes(active.id)) fail("The active tab's page is not in the window")
						else if (!shown.includes(active.id))
							fail(
								"The window's stack " + JSON.stringify(shown) + " leaves out the active page",
							)
						if (lastVisible(active.id) === false) fail("The active tab's page is hidden")
						const bounds = lastBounds(active.id)
						if (bounds && (bounds.width <= 0 || bounds.height <= 0))
							fail("The active tab's page has no area: " + JSON.stringify(bounds))
					}
					// No other tab's page is in the window, except a split's other panes.
					const activeId = state.activeTabId
					const split =
						activeId === null
							? undefined
							: state.splits.find((each) => each.tabs.includes(activeId))
					const allowed = new Set(
						(split?.tabs ?? []).flatMap((id) => {
							const page = pageOf(id)
							return page ? [page.id] : []
						}),
					)
					for (const tab of state.tabs) {
						if (tab.id === state.activeTabId) continue
						const page = pageOf(tab.id)
						if (page && shown.includes(page.id) && !allowed.has(page.id))
							fail("Tab " + tab.id + "'s page is in the window behind the active one")
					}
					if (JSON.stringify(shown) !== JSON.stringify(views))
						fail(
							"The host's stack " +
								JSON.stringify(shown) +
								" is not the window's " +
								JSON.stringify(views),
						)

					// Escape closes what covers the page.
					if (
						action._tag === "Escape" &&
						before.overlay !== null &&
						CLOSES_ON_ESCAPE.has(before.overlay._tag)
					) {
						if (before.menu !== null && before.overlay._tag !== "Menu") {
							if (state.menu !== null) fail("Escape left the menu open")
						} else if (state.overlay !== null)
							fail(
								"Escape left the " +
									before.overlay._tag +
									" open (now " +
									state.overlay._tag +
									")",
							)
					}

					// Escape in Peek's page closes Peek, whichever engine the page is in.
					if (action._tag === "PageEscape" && escapedInPeek && state.peek !== null)
						fail("Escape in Peek's page left Peek open")

					// The keyboard is where the last step put it.
					const focused = lastFocus()
					if (
						state.overlay !== null &&
						state.overlay._tag !== "Find" &&
						state.overlay._tag !== "Peek"
					) {
						if (
							before.overlay?._tag !== state.overlay._tag &&
							state.overlay._tag !== "PermissionPrompt" &&
							state.overlay._tag !== "EnginePrompt" &&
							focused !== overlayView
						)
							fail(
								"The " +
									state.overlay._tag +
									" opened without the keyboard (" +
									focused +
									")",
							)
					}
					if (closedOverlay && state.overlay === null) {
						const page = pageOf(state.activeTabId)
						const expected = page && !page.isDestroyed() ? page.id : shellView
						// A step that closed the tab as well leaves the keyboard on its page, now gone, which the host
						// takes back on its own (the window's own responder): not checked here.
						const gone =
							focused !== undefined && !memory.live.has(focused) && !chromium.live.has(focused)
						if (focused !== expected && !gone)
							fail("Closing the overlay gave the keyboard to " + focused + ", not " + expected)
					}

					// Menus and popovers hang inside the window.
					const size = browser.window.contentSize()
					if (state.menu !== null) {
						const { x, y } = state.menu
						if (x < 0 || y < 0 || x > size.width || y > size.height)
							fail("The menu is outside the window at " + x + "," + y)
					}

					// The engines' jars agree on the sign-ins the store has.
					for (const [key, value] of expectedInWebKit) {
						const [host, name] = key.split(" ")
						const inWebKit = (memory.jars.get(profile()) ?? []).find(
							(each) => each.domain === host && each.name === name,
						)?.value
						if (inWebKit !== value)
							fail(
								`WebKit went to ${host} with ${name}=${inWebKit} where Chromium has ${name}=${value}`,
							)
					}
					if (action._tag === "Wait" && action.ms >= 1100) {
						for (const [owner, cookies] of memory.jars)
							for (const each of cookies) {
								if (!each.name.startsWith("wk_")) continue
								const inChromium = (chromium.jars.get(owner) ?? []).find(
									(other) => other.domain === each.domain && other.name === each.name,
								)
								if (inChromium?.value !== each.value)
									fail(
										`WebKit's ${each.domain} ${each.name}=${each.value} did not reach Chromium (${inChromium?.value})`,
									)
							}
					}

					// The state the UI is sent round-trips through its schema.
					const encoded = Schema.encodeSync(BrowserState)(state)
					const decoded = Schema.decodeUnknownSync(BrowserState)(
						JSON.parse(JSON.stringify(encoded)),
					)
					if (JSON.stringify(Schema.encodeSync(BrowserState)(decoded)) !== JSON.stringify(encoded))
						fail("The browser's state does not round-trip through BrowserState")

					// Each profile's pane marks its own active tab (or the folder it is in), and only it.
					const current = app.root.all(Locator.attr("aria-current", "page"))
					if (current.length > state.profiles.length)
						fail(
							current.length +
								" sidebar rows are marked current in " +
								state.profiles.length +
								" profiles",
						)
					if (activeTab !== undefined && current.length === 0)
						fail("No sidebar row is marked current for the active tab")

					// Nothing failed where no one sees it.
					if (errors.length > 0) fail("Logged: " + errors.join("; "))
					return problems
				}

				for (const [step, action] of actions.entries()) {
					const before = browser.state()
					expectedInWebKit = []
					yield* perform(action).pipe(
						Effect.mapError(
							(cause) =>
								new InvariantBroken({
									step,
									action: describe(action),
									message: "The step failed: " + String(cause),
								}),
						),
					)
					yield* settle
					closedOverlay =
						before.overlay !== null &&
						browser.state().overlay === null &&
						before.overlay._tag !== "PermissionPrompt" &&
						before.overlay._tag !== "EnginePrompt"
					const problems = check(action, before)
					if (problems.length > 0)
						return yield* new InvariantBroken({
							step,
							action: describe(action),
							message: problems.join("\n"),
						})
				}
			}),
		"Hybrid",
		{
			runtime: memoryBrowser({ storage: volatileProfiles }).pipe(
				Layer.provideMerge(Logger.layer([logger], { mergeWithExisting: false })),
			),
		},
	)
}
