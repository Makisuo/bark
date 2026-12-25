/**
 * The model fuzzer's run of one sequence: the real browser (`Browser`) over the memory engines, Chromium's
 * and WebKit's side by side as the Rune host has them (`Hybrid`), with the app's and the overlay's
 * documents mounted in a Play. Each step does what a person, a page or the host does, through the same
 * paths (the window's shortcuts, the UI's documents, the engines' events), and then every invariant is
 * checked. The first one broken stops the run with the step and what was wrong (`InvariantBroken`).
 */
import { BrowserState, type Rect, type TabId } from "@bark/protocol"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { Cause, Clock, Data, type Duration, Effect, Layer, Logger, Match, Schema } from "effect"
import { TestClock } from "effect/testing"
import { CommandLineTool } from "../../../shell/src/cli-install.ts"
import { memoryBrowser } from "../../../shell/src/engine/portable/test-browser.ts"
import type { memoryEngine } from "../../../shell/src/engine/portable/memory.ts"
import type { Command } from "../../../shell/src/engine/portable/transport.ts"
import { publish, sleepThrough, withBrowserPlay } from "../test-browser-play.ts"
import { type Action, describe, type Host, type Run } from "./actions.ts"
import { fuzzDisk } from "./disk.ts"
import { documentProblems, replayProblems } from "./ui-checks.ts"

type Memory = ReturnType<typeof memoryEngine>
type CookieDetails = NonNullable<ReturnType<Memory["jars"]["get"]>>[number]

/** An invariant that did not hold after step `step` (0-based) of the sequence. */
class InvariantBroken extends Data.TaggedError("InvariantBroken")<{
	readonly step: number
	readonly action: string
	readonly message: string
}> {}

const field = HtmlLocator.role("combobox", { name: "Search or enter URL" })

/**
 * A key no one in the document listens for goes nowhere, and a press on a control nothing handles or one
 * that is disabled does nothing, as in a browser; any other failure stands.
 */
const unheard = <E>(cause: Cause.Cause<E>) => {
	const text = Cause.pretty(cause)
	return text.includes("nothing listens") ||
		text.includes("nothing handles") ||
		text.includes("is disabled") ||
		text.includes("disabled control")
		? Effect.void
		: Effect.failCause(cause)
}

/** How many frames a step may take to end. A browser that asks the disk for more on each never comes to rest. */
const FRAMES = 200

/** The roles a person presses or types in: what `ClickUi` picks among. */
const CONTROLS = [
	"button",
	"link",
	"menuitem",
	"menuitemcheckbox",
	"menuitemradio",
	"option",
	"tab",
	"switch",
	"checkbox",
	"radio",
	"treeitem",
	"combobox",
	"textbox",
	"searchbox",
	"slider",
] as const

/** The controls of a document a press can reach: shown, and not disabled. */
const controlsIn = (root: TestHost.TestNode) =>
	CONTROLS.flatMap((role) => HtmlLocator.queryAllByRole(root, role)).filter((node) => {
		const attrs = "attrs" in node ? node.attrs : undefined
		const props = "props" in node ? node.props : undefined
		// The window's own Close quits as ⌘Q does, which the fuzzer leaves to the host fuzzer.
		const classes = (attrs?.class ?? "").split(/\s+/)
		const quits =
			classes.includes("close") &&
			(classes.includes("window-button") || classes.includes("caption-button"))
		return (
			!quits &&
			attrs?.["aria-disabled"] !== "true" &&
			attrs?.disabled === undefined &&
			props?.disabled !== true
		)
	})

/** A locator for one node already found, which a Play step needs. */
const exactly = (node: Locator.Node, description: string): Locator.Locator =>
	Locator.make(description, () => [node] as never)

/** Text as an address carries it: a lone surrogate, which no address can hold, as U+FFFD. */
const encoded = (text: string) =>
	encodeURIComponent(
		text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD"),
	)

/** Ignores what a page event of the given kind would not carry: the plain one is the first text. */
const textOr = (text: string, fallback: string) => (text === "" ? fallback : text)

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

/** What a page asks over the window, which waits its turn under anything else that covers it. */
const PAGE_PROMPTS: ReadonlySet<string> = new Set(["PermissionPrompt", "SignIn", "EnginePrompt"])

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
/** `BARK_FUZZ_TRACE=1` prints the browser after each step, to read a repro by. */
const trace = process.env.BARK_FUZZ_TRACE === "1"

export const runModel = (
	{ flush, steps: actions }: Run,
	options: {
		/** How long, in real time, each request to the disk takes (`fuzzDisk`). */
		readonly diskLatency?: Duration.Input
		/** How long, in milliseconds of real time, the browser takes to go on from each answer (`fuzzDisk`). */
		readonly afterAnswer?: number
		/** Told the browser's state and the test's clock after each step, as the checks see them. */
		readonly onStep?: (state: BrowserState, now: number) => void
	} = {},
) => {
	const disk = fuzzDisk({ latency: options.diskLatency, afterAnswer: options.afterAnswer })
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
				/** Serials for what a page asks and waits on (a permission, a sign-in, a certificate). */
				let asks = 1000
				/** Download ids, apart from the pages'. */
				let downloads = 900_000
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
				/** The pages of Today tabs the last step closed, which must be gone. */
				let closedPages: Array<readonly [TabId, number]> = []
				/** Whether the last step closed the overlay with the keyboard in it. */
				let closedOverlay = false
				/** The pill of what the palette is narrowed to (Tabs, Actions, a site), which its field shows. */
				const scopePill = () =>
					Locator.elements<Locator.Node>(play.root.container).find(
						(node) =>
							node.attrs?.["data-ts-part"] === "token" &&
							node.attrs["aria-label"] !== undefined,
					)
				/** Whether the palette was narrowed when the step began. */
				let narrowed = false

				/**
				 * A key or a press in a document (the overlay's unless `on` names the app's). One no handler turns
				 * into a message is ignored, as a browser ignores it, which the Play has acknowledged; one nobody
				 * listens for goes nowhere.
				 */
				const interact = <E>(step: Effect.Effect<void, E>, on: typeof app | typeof play = play) =>
					step.pipe(
						Effect.catchCause(unheard),
						Effect.andThen(Effect.exit(on.expectIgnored())),
						Effect.asVoid,
					)
				/**
				 * Lets the step end: once the disk has answered it, with two frames after the last that asked the
				 * disk for anything. How many frames depends on what was asked, never on how soon it was answered.
				 */
				const settle = Effect.gen(function* () {
					yield* disk.landed
					for (let quiet = 0, frames = 0; quiet < 2; frames++) {
						if (frames === FRAMES)
							return yield* Effect.die(
								new Error(`The browser still asked the disk for more after ${FRAMES} frames`),
							)
						const asked = disk.asked()
						yield* publish
						yield* disk.landed
						quiet = disk.asked() === asked ? quiet + 1 : 0
					}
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
								if (!tab) return
								const page = tab.zone === "Today" ? browser.contentsOf(tab.id) : undefined
								browser.run({ _tag: "CloseTab", id: tab.id })
								if (page) closedPages.push([tab.id, page.id])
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
						NavigateTyped: ({ index, input }) =>
							Effect.sync(() => {
								const tab = tabAt(index)
								if (tab) browser.run({ _tag: "NavigateTab", id: tab.id, input })
							}),
						FindText: ({ text, forward }) =>
							Effect.sync(() => browser.run({ _tag: "FindInPage", text, forward })),
						PageEvent: ({ index, kind, text }) =>
							Effect.sync(() => {
								const tab = tabAt(index)
								const page = tab && browser.contentsOf(tab.id)
								if (!page || page.isDestroyed()) return
								const engine = ownerOf(page.id)
								const id = page.id
								const parsed = URL.parse(page.url())
								// A page with no site of its own (`about:blank`) asks as a site would.
								const origin =
									parsed === null || parsed.origin === "null"
										? "https://example.org"
										: parsed.origin
								const here = parsed === null ? "about:blank" : page.url().split("#")[0]
								Match.value(kind).pipe(
									Match.when("Title", () =>
										engine.emit({ _tag: "Title", id, title: text }),
									),
									Match.when("Favicon", () =>
										engine.emit({
											_tag: "Favicon",
											id,
											icon: text === "" ? "" : "data:image/png;base64,iVBORw0KGgo=",
										}),
									),
									Match.when("Failed", () =>
										engine.emit({
											_tag: "Failed",
											id,
											message: textOr(text, "Failed"),
											code: -105,
										}),
									),
									Match.when("Unresponsive", () =>
										engine.emit({ _tag: "Unresponsive", id }),
									),
									Match.when("Responsive", () => engine.emit({ _tag: "Responsive", id })),
									Match.when("AudioOn", () =>
										engine.emit({ _tag: "Audio", id, audible: true }),
									),
									Match.when("AudioOff", () =>
										engine.emit({ _tag: "Audio", id, audible: false }),
									),
									Match.when("InPage", () =>
										engine.emit({
											_tag: "InPage",
											id,
											url: here + "#" + encoded(text),
										}),
									),
									Match.when("Close", () => engine.emit({ _tag: "Close", id })),
									Match.when("Permission", () =>
										engine.emit({
											_tag: "Permission",
											id,
											serial: ++asks,
											permissions:
												text === ""
													? ["Camera"]
													: ["Camera", "Microphone", "Location"],
											source: origin,
											mainFrame: true,
										}),
									),
									Match.when("SignIn", () =>
										engine.emit({
											_tag: "SignIn",
											id,
											serial: ++asks,
											host: URL.parse(origin)?.host ?? "example.org",
											realm: text,
											proxy: false,
										}),
									),
									Match.when("Certificate", () =>
										engine.emit({
											_tag: "Certificate",
											id,
											serial: ++asks,
											url: origin + "/",
											error: "ERR_CERT_AUTHORITY_INVALID",
											fingerprint: "sha256/" + text.length,
											mainFrame: true,
										}),
									),
									Match.when("External", () =>
										engine.emit({
											_tag: "External",
											id,
											serial: ++asks,
											url: "mailto:" + encoded(text) + "@example.org",
											app: text === "" ? undefined : "Mail",
											source: origin,
											mainFrame: true,
										}),
									),
									Match.when("Download", () =>
										engine.emit({
											_tag: "Download",
											id: ++downloads,
											profile: profile(),
											page: id,
											url: origin + "/file.bin",
											name: textOr(text, "file.bin"),
											total: 1024,
										}),
									),
									Match.when("Focus", () => engine.emit({ _tag: "Focus", id })),
									Match.when("Pressed", () =>
										engine.emit({
											_tag: "Pressed",
											id,
											shift: text.length % 2 === 1,
											alt: false,
											meta: text.length % 3 === 1,
											ctrl: false,
										}),
									),
									Match.exhaustive,
								)
							}),
						Resize: ({ width, height }) =>
							Effect.sync(() => memory.emit({ _tag: "Size", id: windowId, width, height })),
						DragSidebar: ({ width, hide }) =>
							Effect.sync(() => {
								browser.run({ _tag: "BeginSidebarResize" })
								browser.run({ _tag: "ResizeSidebar", width })
								if (hide) browser.run({ _tag: "HideSidebarByDrag", width })
								browser.run({ _tag: "EndSidebarResize" })
							}),
						FullScreen: ({ value }) =>
							Effect.sync(() => memory.emit({ _tag: "FullScreen", id: windowId, value })),
						Minimize: ({ value }) =>
							Effect.sync(() => memory.emit({ _tag: "Minimized", id: windowId, value })),
						RunAction: ({ id }) => Effect.sync(() => browser.runUserAction(id, "Ui")),
						TabCommand: ({ index, command }) =>
							Effect.sync(() => {
								const tab = tabAt(index)
								if (!tab) return
								if (command === "DuplicateTab") {
									browser.run({ _tag: "SelectTab", id: tab.id })
									return browser.runUserAction("DuplicateTab", "Ui")
								}
								browser.run({ _tag: command, id: tab.id })
							}),
						RenameTab: ({ index, name }) =>
							Effect.sync(() => {
								const tab = tabAt(index)
								if (tab) browser.run({ _tag: "RenameTab", id: tab.id, name })
							}),
						ClickUi: ({ doc, pick }) =>
							Effect.gen(function* () {
								const target = doc === "App" ? app : play
								const found = controlsIn(target.root.container)
								const node = found[pick % Math.max(found.length, 1)]
								if (node === undefined) return
								const name = HtmlLocator.nameOf(target.root.container, node)
								const role = HtmlLocator.roleOf(target.root.container, node)
								if (trace)
									process.stderr.write(
										`[fuzz]    ${found.length} controls; pressing ${role} ${JSON.stringify(name)}\n`,
									)
								yield* interact(
									target.click(exactly(node, `${role} ${JSON.stringify(name)}`)),
									target,
								)
							}),
						KeyUi: ({ doc, key, shift, meta }) => {
							const target = doc === "App" ? app : play
							const details = { shift, meta }
							return doc === "Overlay" && browser.state().overlay?._tag === "Palette"
								? interact(play.keydown(field, key, details))
								: interact(target.press(key, details), target)
						},
						HostSignal: ({ signal }) =>
							Match.value(signal).pipe(
								Match.when("Hidden", () => TestHost.setVisible(false)),
								Match.when("Visible", () => TestHost.setVisible(true)),
								Match.when("Offline", () => TestHost.setOnline(false)),
								Match.when("Online", () => TestHost.setOnline(true)),
								Match.exhaustive,
							),
						Sleep: ({ hours }) =>
							sleepThrough(hours * 3_600_000).pipe(Effect.andThen(TestClock.adjust(1100))),
						Enter: () =>
							browser.state().overlay?._tag === "Palette"
								? interact(play.keydown(field, "Enter"))
								: interact(play.press("Enter")),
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
								yield* interact(play.press("Escape"))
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
								yield* disk.landed
								if (browser.state().profiles.length <= before)
									return yield* Effect.fail("The new profile was not made")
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

				/** How many commands the shell had sent when the step began. */
				let sentBefore = 0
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
						} else if (before.overlay._tag === "Palette" && narrowed) {
							// Escape leaves the scope first, and the next one closes the palette.
							if (state.overlay?._tag !== "Palette")
								fail("Escape in a scope closed the palette")
							else if (scopePill() !== undefined) fail("Escape left the palette narrowed")
						} else if (
							state.overlay !== null &&
							// What waited its turn shows once it has gone: a page's prompt (a sign-in, a permission),
							// or the tab switcher, whose panel comes a moment after ⌃⇥.
							!(
								(PAGE_PROMPTS.has(state.overlay._tag) ||
									state.overlay._tag === "TabSwitcher") &&
								state.overlay._tag !== before.overlay._tag
							)
						)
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
						// A name the sidebar edits (a new folder's, Rename Tab…) has the keyboard in the sidebar.
						const renaming = state.renamingFolder !== null || state.renamingTab !== null
						const expected = !renaming && page && !page.isDestroyed() ? page.id : shellView
						// A rename begun before the overlay opened may go on or have the page take the keyboard back.
						const renamedBefore =
							renaming &&
							(before.renamingFolder !== null || before.renamingTab !== null) &&
							focused !== undefined &&
							(page === undefined
								? focused !== shellView && focused !== overlayView && shown.includes(focused)
								: focused === page.id)
						// A step that closed the tab as well leaves the keyboard on its page, now gone, which the host
						// takes back on its own (the window's own responder): not checked here.
						const gone =
							focused !== undefined && !memory.live.has(focused) && !chromium.live.has(focused)
						// A window the step opened (a Little Arc) has the keyboard on its own page.
						const otherWindow = sent
							.slice(sentBefore)
							.some(([, command]) => command.op === "window" && command.id !== windowId)
						// The browser keeps a Private profile's pages from whoever asks (`contentsOf`): its active page
						// is the one page in the window that is no UI's.
						const hidden =
							!renaming &&
							activeTab !== undefined &&
							page === undefined &&
							focused !== undefined &&
							focused !== shellView &&
							focused !== overlayView &&
							shown.includes(focused)
						if (focused !== expected && !gone && !hidden && !renamedBefore && !otherWindow)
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

					// Every address the shell sends an engine is one the engine can parse.
					for (const [, command] of sent.slice(sentBefore))
						if (command.op === "navigate" && !URL.canParse(command.url))
							fail(
								"The shell sent page " +
									command.id +
									" to " +
									JSON.stringify(command.url) +
									", no URL",
							)

					// A Today tab closed for good lets its page go.
					for (const [tab, id] of closedPages)
						if (!ids.includes(tab) && (memory.live.has(id) || chromium.live.has(id)))
							fail("Page " + id + " of a closed tab is still alive in its engine")

					// The UI's documents: what a person and a screen reader find in them.
					for (const problem of documentProblems("App", app.root.container)) fail(problem)
					for (const problem of documentProblems("Overlay", play.root.container)) fail(problem)
					// The overlay's document draws what the state says covers the page.
					if (state.overlay?._tag === "Palette" && play.root.query(field) === undefined)
						fail("The palette is open but its field is not in the overlay's document")

					// Nothing failed where no one sees it.
					if (errors.length > 0) fail("Logged: " + errors.join("; "))
					return problems
				}

				for (const [step, action] of actions.entries()) {
					const before = browser.state()
					expectedInWebKit = []
					closedPages = []
					sentBefore = sent.length
					narrowed = before.overlay?._tag === "Palette" && scopePill() !== undefined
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
					// The window's Close ends the session, as quitting does: nothing after it is checked.
					if (
						sent
							.slice(sentBefore)
							.some(([, command]) => command.op === "close" && command.id === windowId)
					)
						break
					options.onStep?.(browser.state(), yield* Clock.currentTimeMillis)
					closedOverlay =
						before.overlay !== null &&
						browser.state().overlay === null &&
						before.overlay._tag !== "PermissionPrompt" &&
						before.overlay._tag !== "EnginePrompt"
					if (trace) {
						const now = browser.state()
						process.stderr.write(
							`[fuzz] ${step}. ${describe(action)}\n` +
								`       profile=${profile()} active=${now.activeTabId} page=${pageOf(now.activeTabId)?.id}` +
								` overlay=${now.overlay?._tag ?? "-"} menu=${now.menu !== null} peek=${now.peek !== null}` +
								` focus=${lastFocus()} stack=${JSON.stringify(stack())}\n` +
								`       tabs=${now.tabs.map((tab) => tab.id + ":" + tab.zone + ":" + pageOf(tab.id)?.id).join(" ")}\n`,
						)
					}
					const problems = check(action, before)
					if (problems.length > 0)
						return yield* new InvariantBroken({
							step,
							action: describe(action),
							message: problems.join("\n"),
						})
				}
				// Every instance's `update` gives again what it gave, message by message.
				if (trace)
					process.stderr.write(
						`[fuzz] replaying ${app.root.log().filter((entry) => entry._tag === "Mounted").length} + ` +
							`${play.root.log().filter((entry) => entry._tag === "Mounted").length} mounted instances\n`,
					)
				const replayed = [
					...replayProblems("App", app.root.log()),
					...replayProblems("Overlay", play.root.log()),
				]
				if (replayed.length > 0)
					return yield* new InvariantBroken({
						step: actions.length,
						action: "(the whole run, replayed)",
						message: replayed.join("\n"),
					})
			}),
		"Hybrid",
		{
			flush,
			scheduler: disk.scheduler,
			runtime: memoryBrowser({
				storage: disk.storage,
				// Install Command Line Tool, from a menu the fuzzer opens, finds the tool already linked.
				commandLineTool: Layer.succeed(CommandLineTool, {
					install: () => Effect.succeed({ linked: true, path: "/usr/local/bin/bark" }),
				}),
			}).pipe(
				Layer.provide(disk.engine),
				Layer.provideMerge(Logger.layer([logger], { mergeWithExisting: false })),
			),
		},
	)
}
