import { appDirectory } from "../app-directory.ts"
import { ProfileFailed, ProfileLock } from "./profile.ts"
import { webAddress } from "../web-address.ts"
import { readFileSync } from "node:fs"
import { runeDocument } from "@bark/ui/rune/Document"
import { Done, Heard, nameOf, reading, type Reading } from "@bark/ui/rune/Reader"
import { pictureResources } from "@bark/ui/rune/Pictures"
import {
	type ActionId,
	type BrowserState,
	linkPreviewFill,
	linkPreviewWords,
	ModManifest,
	ShellCommand,
} from "@bark/protocol"
import { wordsOf } from "@bark/ui/Toast"
import { offscreenInput } from "@bark/ui/rune/offscreen"
import type { Input } from "@bark/ui/rune/Host"
import { splitDrag } from "@bark/ui/rune/SplitDrag"
import { join } from "node:path"
import { homedir } from "node:os"
import { SystemAppearance } from "./Appearance.ts"
import { paintEnvironment, themePaint } from "@bark/ui/rune/Styles"
import { blendedColors, shownTheme } from "@bark/ui/theme"
import { Desktop } from "@bark/engine/desktop"
import type { Page } from "@bark/engine"
import { Channel } from "@bark/protocol/channels"
import { Cause, Effect, Exit, FiberSet, Layer, Option, Schedule, Schema } from "effect"
import {
	budget,
	CrashReports,
	crashed,
	describeExit,
	RESTART_WINDOW_MS,
	RuneSupervisor,
	type Outcome,
} from "./Supervisor.ts"
import { RuneLine } from "@bark/ui/rune/Lines"
import { bridgeFrom, ShellBridge, type BarkPreload } from "@bark/ui/ShellBridge"
import { mountShell } from "@bark/ui/rune/Shell"
import { Browser } from "../browser.ts"
import { serveControl } from "../control/Control.ts"
import { emptyImports } from "../engine/trial/empty-imports.ts"
import { developmentBrowser } from "../runtime.ts"
import { SyncHost } from "../sync/host.ts"
import { nativeLayers } from "../engine/portable/platform.ts"
import type { ChromeTransportDefinition } from "../engine/portable/transport.ts"
import { openMenuLink } from "../menu-link.ts"
import { NativeBridge } from "./NativeBridge.ts"
import { RunePlatform } from "./Platform.ts"
import { acceptPages, reportChecked, reportChecking, smoke } from "../engine/trial/window.ts"
import { headless } from "../env.ts"
import { checkFileUpload, checkLeavePage, checkPermissionPrompts } from "../engine/trial/features.ts"
import { watchLateness, watchStalls } from "../engine/trial/invariants.ts"
import { checkAgent } from "../engine/trial/agent.ts"
import { checkDownloads } from "../engine/trial/downloads.ts"
import { fuzzHost } from "../engine/trial/fuzz.ts"
import { fuzzOptions } from "../engine/trial/fuzz-options.ts"
import {
	checkContentBlocking,
	checkCookieSync,
	checkEarlyPopup,
	checkElectronSignIns,
	checkExtensionPopup,
	checkPageKeptKeys,
	checkPageKeys,
	checkPages,
	checkRendererGone,
	checkScrolledDraw,
	checkWidevine,
	checkWidevineHandoff,
	type PageClick,
	type PageKey,
} from "../engine/trial/pages.ts"

/** How many times a minute the native side is sent a whole tree after losing a patch. */
const RESYNCS = 3
/**
 * One run of the browser on a native process of its own, until the browser quits or the process goes.
 * `restarted` when the last one crashed: the browser comes back as it was saved.
 */
const launch = (restarted: boolean, start: URL | undefined) =>
	Effect.gen(function* () {
		const platform = yield* RunePlatform
		const { engines, binary, incoming } = platform
		const reports = yield* CrashReports
		const supervisor = yield* RuneSupervisor
		const profile = yield* ProfileLock
		const native = yield* NativeBridge
		const appearance = yield* SystemAppearance
		const documents = new Map<number, ReturnType<typeof runeDocument>>()
		/** A quit on a signal, or after the native process has gone: nobody is there to answer a question. */
		let unasked = false
		/** What the browser does for the native side's lines, once it is up (`mainLoop`). */
		let running: Running | undefined
		let reduceMotion = false
		/** The native window is up and reads commands (`bark_attach`). */
		let attached = false
		let slideId = 0
		let sidebarTick: ((progress: number) => void) | undefined
		/**
		 * Moves the docked sidebar (`sidebar`) or the floating one (`floating`) with the window's display link
		 * (`sidebarClock`), to where `move` says at each tick: Rune's line for it, at the left edge it returns.
		 * One clock serves both, so a slide that starts stops the one under way. The docked sidebar's line ends
		 * with `end`, which hands it back to the layout; the floating one stays where its last tick put it,
		 * out of sight after a hide until the state that hides it arrives.
		 */
		const slide = (
			line: "sidebar" | "floating",
			duration: number,
			move: (progress: number) => number,
		) => {
			const generation = ++slideId
			const clock = (ms: number) =>
				write(JSON.stringify({ op: "sidebarClock", id: windowId, generation, duration: ms }))
			const tick = (progress: number) => {
				const left = move(progress)
				if (progress < 1 || line === "floating") write(line + " " + left)
			}
			sidebarTick = tick
			tick(0)
			clock(duration)
			return () => {
				if (sidebarTick !== tick) return
				sidebarTick = undefined
				clock(0)
				if (line === "sidebar") write("sidebar end")
			}
		}
		let windowId: number | undefined
		let overlayId: number | undefined
		let toolbarId: number | undefined
		let secondaryWindow: number | undefined
		/** The views each window last stacked, back to front, for a smoke run (`stack`). */
		const stacks = new Map<number, ReadonlyArray<number>>()
		let toastProbe = ""
		/** What Rune's view heard of the smoke run's pointer moves (`testHover` in `Window.swift`). */
		const hovered: Array<string> = []
		/** What the native process read of a window for the smoke run, by the request's number (`Reader.swift`). */
		const axAnswers = new Map<number, string>()
		let receivedIcon = false
		/** The shell's tree laid out by Rune off screen, for where its parts are in a smoke run. */
		const layout = smoke ? offscreenInput(binary) : undefined
		const replay = process.env.BARK_RUNE_INPUT === "offscreen" ? layout : undefined
		let input: ((event: typeof Input.Type) => boolean) | undefined
		/** Takes what the native process said that is the shell's; the rest is the page engine's. */
		const heard = (said: RuneLine) =>
			RuneLine.match(said, {
				// The native side could not read a patch, so its tree is behind this one: it gets the whole tree.
				PatchLost: () => resync(() => shell?.resync()),
				SurfaceLost: ({ id }) => resync(() => documents.get(id)?.resync()),
				CoverDrawn: ({ id }) => documents.get(id)?.coverDrawn(),
				OverlayBlur: () => {
					if (overlayId !== undefined) documents.get(overlayId)?.windowBlur()
				},
				SidebarFrame: ({ generation, time }) => {
					if (generation === slideId) sidebarTick?.(time)
				},
				SelectAt: ({ target, index }) => running?.selectAt(target === "profile", index),
				MenuAction: ({ id }) => running?.menuAction(id),
				Link: ({ place, page, address }) => running?.openLink(place, page, address),
				Motion: ({ reduce }) => {
					reduceMotion = reduce
				},
				Toast: ({ said }) => {
					toastProbe = said
				},
				Hovered: ({ said }) => {
					hovered.push(said)
				},
				Ax: ({ serial, answer }) => {
					axAnswers.set(serial, answer)
				},
				Appearance: ({ scheme }) => {
					// The window says how the system looks as it attaches, and reads commands from then on.
					appearance.report(scheme)
					attached = true
				},
				// The native process asks before it quits (`Leaving` in `AppHost.swift`). Before there is a browser
				// there is nothing to save.
				QuitAsked: () => (running?.askToQuit ?? quitNow)(),
				Quit: () => (running?.leave ?? quitNow)(),
				Event: ({ input: event }) => {
					if (event.surface) documents.get(event.surface)?.input(event)
					else {
						running?.routeSplitDrag(event)
						input?.(event)
					}
				},
			})
		const { exit, write, dispatch, listen, ask } = native
		/** Each engine's pages, on a channel of the native line of its own, the browser's engine first. */
		const [browserEngine, ...otherEngines] = engines
		const browserPages = native.pages(browserEngine, profile.directory)
		const otherPages = otherEngines.map((engine) => native.pages(engine, profile.directory))
		/** The browser's engine: the one a tab opens in, which the check site names in a smoke run (`check.html`). */
		const pagesName = browserPages.name
		yield* native.hear(heard)

		/** Tells the native process, which may be holding the system's quit, how it went (`terminate`). */
		const answerQuit = (going: boolean) =>
			write(JSON.stringify({ op: "terminate", id: windowId, value: going }))
		/** The native process was asked to go: its exit is no crash. */
		let stopped = false
		const quitNow = () => {
			answerQuit(true)
			chrome.quit()
		}
		/** The shell's own tree, for sending again (`resync`). */
		let shell: { readonly resync: () => void } | undefined
		/** A native side that keeps losing patches is not sent the tree again and again. */
		const resyncs = budget(RESYNCS, RESTART_WINDOW_MS)
		const resync = (send: () => void) => {
			if (resyncs(Date.now())) send()
			else reports.stray("Rune keeps losing patches", new Error("No more snapshots sent this minute"))
		}

		// The main surface has an identity for the state publisher and command checks.
		let main: number | undefined
		let receiveState: Parameters<BarkPreload["onState"]>[0] | undefined
		const bridge = bridgeFrom(
			{
				ready: () =>
					main !== undefined &&
					dispatch({ _tag: "Message", id: main, channel: Channel.ready, payload: null }),
				send: (payload) =>
					main !== undefined &&
					dispatch({ _tag: "Message", id: main, channel: Channel.command, payload }),
				onState: (listener) => {
					receiveState = listener
					return () => {
						receiveState = undefined
					}
				},
				onHistory: () => () => {},
			},
			(state) => {
				presentScheme(state)
				presentToast(state)
				presentLinkPreview(state)
			},
		)
		/** The theme's scheme, which native controls (the sidebar's blur, alerts, choosers) take. */
		let lastScheme: string | undefined
		const presentScheme = (state: BrowserState) => {
			const scheme = shownTheme(state).backdrop.scheme
			if (windowId === undefined || scheme === lastScheme) return
			lastScheme = scheme
			write(JSON.stringify({ op: "scheme", id: windowId, dark: scheme === "Dark" }))
		}
		/**
		 * The link preview, which the host draws beside the toast so the link under it stays the page's
		 * (`LinkPreview.swift`): its words, the space's darkened colour and the page's frame, or nothing.
		 */
		let lastLinkPreview = ""
		const presentLinkPreview = (state: BrowserState) => {
			if (windowId === undefined) return
			const preview = state.linkPreview
			const next = JSON.stringify(
				preview === null
					? { op: "linkPreview", id: windowId }
					: {
							op: "linkPreview",
							id: windowId,
							...linkPreviewWords(preview),
							fill: linkPreviewFill(blendedColors(shownTheme(state).backdrop)[0]),
							...preview.frame,
						},
			)
			if (next !== lastLinkPreview) write(next)
			lastLinkPreview = next
		}
		let lastToast = ""
		let leaving = false
		const presentToast = (state: BrowserState) => {
			if (windowId === undefined || overlayId === undefined) return
			const toast = state.toast
			const base = { op: "toast", id: windowId, overlay: overlayId }
			if (!toast) {
				const interrupt = state.overlay !== null
				if (lastToast || (interrupt && leaving)) {
					write(JSON.stringify({ ...base, interrupt }))
					leaving = !interrupt
					lastToast = ""
				}
				return
			}
			const { text, glyph } = wordsOf(toast, state.platform === "darwin")
			// The toast's own colours on the web (`.toast-pill`): the theme's inks on the site surface.
			const paint = themePaint(paintEnvironment(state))
			const next = JSON.stringify({
				...base,
				serial: toast.id,
				zoom: toast.zoom ?? null,
				text,
				glyph,
				dark: paint.scheme === "dark",
				// No tick on a toast that says something failed, or that asks for a key (Use Both's).
				failed: toast.kind === "WindowFailed" || toast.kind === "PressAgain",
				ink: paint["ink-text"],
				muted: paint["ink-muted"],
				accent: paint["ink-accent"],
				palette: paint["ink-palette"],
				top: paint.sheet,
				bottom: paint["sheet-end"],
				rim: paint.rim,
				edge: paint.edge,
			})
			if (next !== lastToast) write(next)
			lastToast = next
			leaving = false
		}
		/** What runs for as long as this run does, and stops with it. */
		const runFork = yield* FiberSet.makeRuntime()
		const pictures = pictureResources(
			(id, url) => dispatch({ _tag: "Resource", id, url }),
			(id, url, side) =>
				runFork(
					Effect.map(
						platform.picture?.(ask, url, side) ?? Effect.succeed(Option.none<string>()),
						(png) =>
							pictures.receive(
								id,
								"image/png",
								Option.getOrElse(png, () => ""),
							),
					),
				),
		)
		const primaryPictures = pictures.stream((patch) => {
			if (
				smoke &&
				patch.put.some(
					(item) =>
						item.attrs.imageData?.startsWith("data:image/png;") &&
						item.attrs.src?.startsWith("bark-icon:"),
				)
			)
				receivedIcon = true
			write("patch " + JSON.stringify(patch))
		})
		const chrome: ChromeTransportDefinition = {
			listen,
			quit() {
				stopped = true
				native.quit()
			},
			send(cmd) {
				if (cmd.op === "resource") return void pictures.receive(cmd.id, cmd.mime, cmd.data)
				if (cmd.op === "ui") {
					const { id, query } = cmd
					documents.get(id)?.mount(query)
					dispatch({ _tag: "Finish", id })
					return
				}
				if (cmd.op === "window") {
					if (cmd.role === "main") {
						windowId = cmd.id
					} else if (smoke) secondaryWindow = cmd.id
				}
				if (cmd.op === "createUi") {
					const id = cmd.id
					if (cmd.role === "overlay") overlayId = id
					if (cmd.role === "little") toolbarId = id
					if (cmd.role === "main") main = id
					else {
						write(JSON.stringify({ op: "surface", id }))
						documents.set(
							id,
							runeDocument(
								id,
								write,
								(channel, payload) => dispatch({ _tag: "Message", id, channel, payload }),
								replay ? binary : undefined,
								appDirectory,
								pictures.stream((patch) =>
									write("surface " + id + " " + JSON.stringify(patch)),
								),
								(view, error) => {
									reports.stray("Rune document " + view + " failed", error)
									running?.showFailure()
								},
							),
						)
					}
					dispatch({ _tag: "Ready", id })
					return
				}
				const doc = documents.get(cmd.id)
				if (doc) {
					if (cmd.op === "message") return doc.message(cmd.channel, cmd.payload)
					if (cmd.op === "bounds") doc.resize(cmd.rect)
					if (cmd.op === "dispose") {
						doc.dispose()
						documents.delete(cmd.id)
					}
					return write(JSON.stringify(cmd))
				}
				if (cmd.id === main) {
					if (cmd.op === "message" && cmd.channel === Channel.state) receiveState?.(cmd.payload)
					// The shell has no view of its own to focus: its keys arrive through the window's.
					if (cmd.op === "focus" && windowId !== undefined)
						write(JSON.stringify({ op: "focusShell", id: windowId }))
					return
				}
				// The main Rune layer is the window background. The host composites the remaining
				// native panels and website views in their requested order above it.
				if (smoke && cmd.op === "stack") stacks.set(cmd.id, cmd.pages)
				if (cmd.op === "stack" && main !== undefined) {
					const pages = cmd.pages.slice(cmd.pages.indexOf(main) + 1)
					return write(JSON.stringify({ ...cmd, pages }))
				}
				write(JSON.stringify(cmd))
			},
		}
		const runtime = developmentBrowser(
			"about:blank",
			smoke ? emptyImports : undefined,
			incoming,
			platform.updater,
		).pipe(
			// Only hosts with a secure key store provide sync.
			Layer.provide(
				smoke || headless || !platform.sync
					? Layer.empty
					: Layer.succeed(SyncHost, platform.sync(ask)),
			),
			Layer.provideMerge(
				nativeLayers({
					chrome,
					host: { root: profile.directory, persistent: !smoke, idStep: 1 },
					engines: [browserPages, ...otherPages],
					// The platform's secret store's; a smoke run keeps nothing on disk and never asks it, and a
					// headless one never asks it either, since its prompt would be the person's to answer.
					...(!smoke &&
						!headless &&
						platform.cookieKey && { cookieKey: platform.cookieKey(profile.directory) }),
					desktop: {
						drawsMenus: true,
						...(process.env.BARK_PROFILE_DIR === undefined && {
							downloads: join(homedir(), "Downloads"),
						}),
						// Headless, as a smoke run, nobody is there to answer the host's own questions.
						...platform.desktop(native, () => attached, smoke || headless),
						...(!smoke &&
							platform.holdsQuit && { quits: { asked: () => !unasked, answered: answerQuit } }),
						prefersReducedMotion: () => reduceMotion,
						...(platform.sidebarClock && {
							animateSidebar: (duration, move) => slide("sidebar", duration, move),
							animateFloatingSidebar: (duration, move) => slide("floating", duration, move),
						}),
						appearance: appearance.current,
						appearanceChanges: appearance.changes,
						appearanceKnown: appearance.known,
					},
				}),
			),
		)
		const mainLoop = Effect.gen(function* () {
			const browser = yield* Browser
			const desktop = yield* Desktop
			// The socket agents and the `bark` command connect to, while agent control is on.
			yield* serveControl
			// The menu bar's menus, which follow the browser (`app-menu.ts`).
			if (platform.menu) yield* platform.menu(browser, write)
			// From here what nothing else caught is logged in the browser, which reports it as it does its own
			// errors, when the user shares usage (`telemetry.ts`).
			yield* reports.throughBrowser
			// What the native side's lines do now that there is a browser; until it is gone.
			yield* Effect.acquireRelease(
				Effect.sync(() => {
					running = {
						showFailure: () => {
							browser.run(ShellCommand.cases.CloseOverlay.make({}))
							browser.showToast("WindowFailed")
						},
						leave: desktop.quit,
						quitGone: desktop.quitGone,
						// A smoke run has nobody to answer "Quit Bark?".
						askToQuit: smoke ? desktop.quit : browser.requestQuit,
						selectAt: (profile, index) => {
							if (profile) browser.selectProfileAt(index)
							else browser.selectTabAt(index)
						},
						openLink: openMenuLink(browser, incoming.deliver),
						menuAction: (id) => browser.runUserAction(id, "Menu"),
						routeSplitDrag: splitDrag(
							() => (overlayId === undefined ? undefined : documents.get(overlayId)),
							() => browser.state(),
							(command) => browser.run(command),
						),
					}
				}),
				() =>
					Effect.sync(() => {
						running = undefined
					}),
			)
			let logSession = 0,
				compact = 0,
				openFocus = 0
			let button = 0
			let plus = 0
			let controls = 0
			// The pinned extension's button, in whichever address bar shows it (`checkExtensionPopup`).
			let extensionButton = 0
			let grain = ""
			let scheme = ""
			let rows = 0
			let newTab = 0
			// The window says how the system looks as it attaches, before it can draw anything: the first
			// picture is in the right scheme, rather than Light until the report comes.
			yield* appearance.known
			shell = input = yield* mountShell((patch) => {
				write((patch.snapshot ? "snapshot " : "patch ") + JSON.stringify(patch))
				primaryPictures.patch(patch)
				if (smoke) {
					layout?.update(patch)
					for (const item of patch.put) {
						if (item.attrs.class?.split(" ").includes("new-button")) plus = item.id
						if (item.attrs.label === "Log focus session, 1 / 4") compact = item.id
						if (item.attrs.label === "Open Track focus sessions") openFocus = item.id
						if (item.attrs.label === "Log session") logSession = item.id
						if (item.attrs.label === "Site Controls") controls = item.id
						if (item.attrs.class?.split(" ").includes("extension-action"))
							extensionButton = item.id
						if (item.attrs.grain) grain = item.attrs.grain
						if (item.attrs.scheme) scheme = item.attrs.scheme
					}
					newTab =
						patch.put.find((item) => item.attrs.class?.split(" ").includes("new-tab"))?.id ??
						newTab
					button =
						patch.put.find((item) => item.attrs.label === pagesName + " · Engine check")?.id ??
						button
					rows = patch.put.find((item) => item.attrs.virtual)?.children.length ?? rows
				}
			}, appDirectory).pipe(Effect.provideService(ShellBridge, bridge))
			if (process.env.BARK_TRIAL_SMOKE !== "1") {
				// A browser started again after a crash has its tabs back, the address among them.
				if (start && !restarted) {
					const id = browser.activeTabId()
					const page = id && browser.contentsOf(id)
					if (page && page.url() === "about:blank") page.load(start.href)
					else browser.openTab(start.href, true, "Today")
				}
				if (browser.state().overlay?._tag !== "Intro") browser.window.activate()
				return yield* Effect.never
			} else {
				const wait = (ready: () => boolean) =>
					Effect.sync(ready).pipe(
						Effect.repeat({ schedule: Schedule.spaced(30), until: Boolean }),
						Effect.timeout("10 seconds"),
						Effect.tapError(() =>
							Effect.sync(() =>
								console.error(
									"Timed out",
									ready.toString(),
									toastProbe,
									browser.state().overlay?._tag,
								),
							),
						),
					)
				const welcome = overlayId === undefined ? undefined : documents.get(overlayId)
				if (!welcome) return yield* Effect.die("Missing first-launch overlay")
				// The intro may be past Building by the time the shell is up: it is looked for among the phases
				// it has been in, not only the one it is in.
				yield* wait(() => welcome.introReached("Building"))
				yield* wait(() => welcome.find("Get Started") !== undefined)
				yield* Effect.sleep("900 millis")
				welcome.click("Share anonymous usage")
				yield* wait(() => welcome.find("Share anonymous usage", false) !== undefined)
				welcome.click("Get Started")
				yield* wait(() => !browser.state().usageSharing && welcome.find("Dusk") !== undefined)
				yield* Effect.sleep("700 millis")
				welcome.click("Dusk")
				yield* wait(() => {
					const state = browser.state()
					return state.themes.find((t) => t.id === state.themeId)?.name === "Dusk"
				})
				welcome.click("Continue")
				yield* wait(() => welcome.find("Not Now") !== undefined)
				yield* Effect.sleep("700 millis")
				welcome.click("Not Now")
				yield* wait(() => welcome.introPhase() === "Returning")
				yield* wait(() => welcome.introPhase() === "Opening")
				yield* wait(() => welcome.introPhase() === "")
				// Alternate keyboard skips and full playback, then interrupt each onboarding replay.
				const repetitions = Math.min(
					20,
					Math.max(1, Number.parseInt(process.env.BARK_RUNE_MOTION_RUNS ?? "1", 10) || 1),
				)
				for (let run = 0; run < repetitions; run++) {
					const played = welcome.introMark()
					browser.runUserAction("PlayIntro", "Ui")
					yield* wait(() => welcome.introReached("Building", played))
					if (run % 2 === 0) welcome.key("Escape")
					else yield* wait(() => welcome.introPhase() === "Opening")
					yield* wait(() => welcome.introPhase() === "")
					const shown = welcome.introMark()
					browser.runUserAction("ShowOnboarding", "Ui")
					yield* wait(() => welcome.introReached("Building", shown))
					if (replay) welcome.key("Escape")
					else welcome.click("intro")
					yield* wait(() => welcome.find("Get Started") !== undefined)
					yield* Effect.sleep("850 millis")
					welcome.key("Enter")
					yield* wait(() => welcome.find("Dusk") !== undefined)
					browser.run(ShellCommand.cases.CloseOverlay.make({}))
					yield* wait(() => welcome.introPhase() === "")
				}
				console.log(
					"Native first launch, privacy, theme, Not Now, eye reveal, replay and onboarding skip passed",
				)
				yield* acceptPages()
				yield* wait(() => button !== 0)
				const id = browser.activeTabId()
				const page = id && browser.contentsOf(id)
				if (!page || (yield* page.run("document.querySelector('h1').textContent")) !== pagesName)
					return yield* Effect.die("Missing engine page in the Rune shell")
				yield* wait(() => receivedIcon)
				console.log("Native profile favicon delivered to Rune")
				/**
				 * A press goes to the engine of the page pressed, with its tag, as everything sent to its pages
				 * does. The page pressed is the tab in front, whose engine the trial names when there are two;
				 * any other is the browser's engine's.
				 */
				const pressedIn = (target: Page) => {
					const front = browser.activeTabId()
					const shown = front !== null && browser.contentsOf(front) === target
					const named = shown ? browser.state().engineTrial?.current : undefined
					return (otherPages.find((line) => line.name === named) ?? browserPages).stamp
				}
				/** A key typed in the window as a person types it, through AppKit (`testKey`). */
				const typeKey: PageKey = (key, code, modifiers = "", unmodified) =>
					write(JSON.stringify({ op: "testKey", id: windowId, key, code, modifiers, unmodified }))
				// The fuzz mode (`--fuzz`): random steps on this host and engine, in place of the scripted checks.
				const fuzzing = fuzzOptions(process.env)
				if (fuzzing !== undefined) {
					const surface = overlayId === undefined ? undefined : documents.get(overlayId)
					const main = windowId
					if (surface === undefined || main === undefined)
						return yield* Effect.die("Missing the window or the overlay to fuzz")
					return yield* fuzzHost(
						page,
						{
							drawn: (target) => ask({ op: "testDrawn", id: main, page: target?.id }),
							keysHandled: Effect.suspend(() => ask({ op: "testKeysHandled", id: main })),
							hover: (to) =>
								Effect.gen(function* () {
									const heard = hovered.length
									write(JSON.stringify({ op: "testHover", id: main, ...to }))
									yield* wait(() => hovered.length > heard)
									return hovered[heard] === "heard"
								}),
							move: (target, x, y) =>
								write(
									JSON.stringify({
										op: "testMove",
										id: target.id,
										x,
										y,
										...pressedIn(target),
									}),
								),
							shortcut: (key, code, modifiers) =>
								write(JSON.stringify({ op: "testShortcut", id: main, key, code, modifiers })),
							key: typeKey,
							overlayShows: (text) => surface.find(text) !== undefined,
							size: () => browser.window.contentSize(),
						},
						fuzzing,
					)
				}
				// From here every check runs against the scenario's invariants (`invariants.ts`): the launcher
				// counts Bark's helpers now, and both main threads are watched for stalls until the checks end.
				yield* reportChecking
				const shellStalls = yield* watchLateness()
				const nativeStalls = yield* watchStalls(
					ask({ op: "testDrawn", id: windowId, page: 0 }).pipe(Effect.ignore),
				)
				yield* checkDownloads(page)
				yield* checkAgent(page)
				yield* checkContentBlocking(page)
				// A press on a page needs the window ordered in, which a headless one is, clear; a hidden one
				// (`BARK_WINDOW=hidden`) is not, whichever way the run's own input goes.
				yield* checkPages(
					page,
					process.env.BARK_WINDOW === "hidden"
						? undefined
						: (target, x, y, keys) =>
								write(
									JSON.stringify({
										op: "testClick",
										id: target.id,
										x,
										y,
										...keys,
										...pressedIn(target),
									}),
								),
					// A move needs no window on screen.
					(target, x, y) =>
						write(JSON.stringify({ op: "testMove", id: target.id, x, y, ...pressedIn(target) })),
				)
				// A site's shortcuts reach its page, and Bark's stay Bark's, typed as a person types them. The
				// page is clicked in a hidden window too: AppKit hands it a press however the window is shown.
				const clickPage: PageClick = (target, x, y) =>
					write(JSON.stringify({ op: "testClick", id: target.id, x, y, ...pressedIn(target) }))
				yield* checkPageKeys(page, clickPage, typeKey)
				// A page's use of Bark's keys wins, but for the keys that manage Bark.
				yield* checkPageKeptKeys(page, clickPage, typeKey)
				// What a page asks of its browser beyond the checks above, after the keys, whose page has the keyboard from its own click (`tests/page-features.tsv`).
				yield* checkFileUpload(page)
				yield* checkPermissionPrompts(page)
				yield* checkLeavePage(page)
				yield* checkScrolledDraw(page)
				yield* checkElectronSignIns(page)
				// With both engines in the window, the cookies they share through the profile's store.
				if (browser.state().engineTrial?.sameWindow === true) yield* checkCookieSync(page)
				if (pagesName === "Chromium") {
					const tabs = browser.state().tabs.length
					yield* checkWidevine(page.url())
					yield* wait(() => browser.activeTabId() === id && browser.state().tabs.length === tabs)
					if (browser.state().engineTrial?.sameWindow === true) {
						yield* checkWidevineHandoff(page.url())
						yield* wait(
							() => browser.activeTabId() === id && browser.state().tabs.length === tabs,
						)
					}
				}
				/**
				 * The tab in front is what the window draws, not whatever page is behind it: its page is in the
				 * window, and so is something of the engine's inside it that draws (`testDrawn`). A Chromium tab
				 * made in the background once kept its page hidden inside, and the window showed another.
				 */
				const drawn = (target: Page | undefined) =>
					ask({ op: "testDrawn", id: windowId, page: target?.id }).pipe(
						Effect.repeat({ schedule: Schedule.spaced(50), until: (shown) => shown === true }),
						Effect.timeout("10 seconds"),
						Effect.tapError(() =>
							Effect.sync(() =>
								console.error("The window does not draw", target?.url(), "in front"),
							),
						),
					)
				const second = browser.openTab("about:blank", true, "Today")
				yield* wait(() => browser.activeTabId() === second && rows === 2)
				yield* drawn(browser.contentsOf(second))
				const click = (id: number) => {
					if (!replay) return write("click " + id)
					if (!input?.(replay.click(id, browser.window.contentSize())))
						throw new Error("Missing host handler " + id)
				}
				console.log("Testing", replay ? "offscreen Rune input" : "AppKit input")
				click(button)
				yield* wait(() => browser.activeTabId() === id)
				yield* drawn(page)
				console.log(
					"The window drew the tab in front, a tab made behind and the one switched back to",
				)
				/**
				 * The pointer moved through AppKit over a tab, over New Tab, into the page and out of the window,
				 * while Rune's view holds the keyboard of a window that is not key, as it is whenever a popup, a
				 * panel or another app is in front. AppKit gave Rune's view no move of its own then: a row stayed
				 * lit where the pointer had been, while AppKit's tooltip showed the row the pointer was on.
				 */
				const size = browser.window.contentSize()
				const middle = (id: number) => {
					const rect = layout?.rect(id, size)
					if (!rect) throw new Error("Missing Rune layout of node " + id)
					return { x: rect[0] + rect[2] / 2, y: rect[1] + rect[3] / 2 }
				}
				for (const [step, to] of [
					["a tab", middle(button)],
					["New Tab", middle(newTab)],
					["the page", { x: size.width - 40, y: size.height / 2 }],
					["out of the window", { x: -1, y: -1, out: true }],
				] as const) {
					const heard = hovered.length
					write(JSON.stringify({ op: "testHover", id: windowId, ...to }))
					yield* wait(() => hovered.length > heard)
					if (hovered[heard] !== "heard")
						return yield* Effect.die(`Rune's view did not hear the pointer move onto ${step}`)
				}
				console.log(
					"Rune's view heard the pointer over two rows, into the page and out of the window",
				)
				const overlay = overlayId === undefined ? undefined : documents.get(overlayId)
				const surface = overlayId
				if (!overlay || surface === undefined || !newTab)
					return yield* Effect.die("Missing Rune overlay or New Tab button")
				// The window as a screen reader meets it, read back through AppKit's accessibility API.
				let asked = 0
				const ax = (request: Readonly<Record<string, unknown>>) =>
					Effect.gen(function* () {
						const serial = ++asked
						write(JSON.stringify({ id: windowId, ...request, serial }))
						yield* wait(() => axAnswers.has(serial))
						const answer = axAnswers.get(serial) ?? ""
						axAnswers.delete(serial)
						return answer
					})
				/** Reads `window` until a reader meets what `check` asks: a tree follows its frame. */
				const meets = (check: (now: Reading) => void, window = windowId) =>
					ax({ op: "axRead", id: window }).pipe(
						Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Heard))),
						Effect.map(reading),
						Effect.tap((now) =>
							Effect.try({
								try: () => check(now),
								catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
							}),
						),
						Effect.retry({ schedule: Schedule.spaced(50), times: 60 }),
						Effect.orDie,
					)
				/** Does to the overlay's part `key` what a reader does, through the element AppKit hands it. */
				const act = (key: number | undefined, action: string, value?: string) =>
					ax({ op: "axAct", surface, key: String(key), action, value }).pipe(
						Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Done))),
						Effect.flatMap(({ done }) =>
							done ? Effect.void : Effect.die("A reader could not " + action + " node " + key),
						),
					)
				const check = (name: string) =>
					wait(() => overlay.find(name) !== undefined).pipe(
						Effect.tap(() => Effect.sync(() => overlay.check(name))),
						Effect.tapError(() =>
							Effect.sync(() => console.error("Missing native control", name)),
						),
					)
				const dismiss = () =>
					Effect.gen(function* () {
						browser.run(ShellCommand.cases.CloseOverlay.make({}))
						yield* wait(
							() =>
								browser.state().overlay === null &&
								overlay.find("palette-input") === undefined,
						)
					})
				const shortcut = (key: string, code: number, modifiers = "⌘") =>
					write(JSON.stringify({ op: "testShortcut", id: windowId, key, code, modifiers }))
				shortcut("tab", 48, "⌃")
				yield* wait(() => browser.activeTabId() === second)
				const first = browser.state().tabs[0]?.id === id
				shortcut(first ? "1" : "9", first ? 18 : 25)
				yield* wait(() => browser.activeTabId() === id && browser.state().tabs.length === 2)
				shortcut("f", 3)
				yield* wait(() => browser.state().overlay?._tag === "Find")
				// The find bar covers a corner of the page: a reader has its field, and still the rest.
				yield* meets((now) => {
					now.part(surface, overlay.find("Find in page"), { role: "AXTextField", focused: true })
					// The window's own tree comes a frame after a reader first asks for it: wait for its buttons.
					if (!now.shell.some((part) => part.role === "AXButton") || now.pages.length === 0)
						throw new Error("The find bar hid the window from a reader")
				})
				yield* dismiss()
				shortcut("s", 1)
				yield* wait(() => !browser.state().sidebarVisible)
				yield* Effect.sleep("65 millis")
				shortcut("s", 1)
				yield* wait(() => browser.state().sidebarVisible && !sidebarTick)
				console.log("Native tab cycling, numbered selection, Find and sidebar reversal passed")
				browser.runUserAction("ZoomIn", "Ui")
				yield* wait(() => toastProbe.includes("rise") || toastProbe.includes("reduced"))
				const before = browser.state().toast
				browser.runUserAction("ZoomIn", "Ui")
				yield* wait(
					() =>
						browser.state().toast?.zoom !== before?.zoom &&
						(toastProbe.includes("transition") || toastProbe.includes("reduced")),
				)
				if (browser.state().toast?.id !== before?.id)
					return yield* Effect.die("Zoom restarted its entrance")
				console.log("Native zoom", toastProbe)
				// With nothing open a reader meets the shell, then the page, and the toast while it shows.
				yield* meets((now) => {
					now.closed(surface)
					if (
						!now.met.some(
							(part) => part.role === "AXStaticText" && nameOf(part)?.startsWith("Zoom"),
						)
					)
						throw new Error("A reader does not meet the toast")
				})
				click(newTab)
				yield* check("Search or enter URL")
				yield* wait(() => toastProbe === "hidden")
				// The palette is a sheet: its field has the keyboard, its rows are read, nothing behind is.
				const field = overlay.find("Search or enter URL")
				yield* meets((now) => {
					now.modal(surface)
					now.part(surface, field, { role: "AXTextField", name: "Search or enter URL" })
					// The field keeps the keyboard. While it highlights a row it names that row as its active
					// descendant, and AccessKit then says the row is focused, as a browser does for a combobox,
					// so that a reader speaks each row the arrow keys reach.
					const focused = now.of(surface).find((each) => each.id === now.focused?.id)
					if (
						focused?.id !== String(field) &&
						!(focused?.role === "AXStaticText" && focused.selected)
					)
						throw new Error("Neither the palette's field nor its highlighted row is focused")
					now.part(surface, overlay.find("Results"), { role: "AXList", name: "Results" })
					if (!nameOf(now.part(surface, overlay.find("palette-row"), { role: "AXStaticText" })))
						throw new Error("A palette row has no name")
				})
				yield* act(field, "value", "ax.test")
				yield* wait(() => overlay.find("ax.test") !== undefined)
				yield* act(field, "value", "")
				yield* wait(() => overlay.find("ax.test") === undefined)
				console.log("A screen reader met the palette, alone, and typed in its field")
				overlay.key("rune.test")
				yield* wait(() => overlay.find("rune.test") !== undefined)
				write(JSON.stringify({ op: "control", id: overlayId, action: "testCompose" }))
				yield* Effect.sleep("80 millis")
				yield* check("rune.test")
				write(JSON.stringify({ op: "control", id: overlayId, action: "testCommit" }))
				yield* wait(() => overlay.find("rune.test仮名🌲") !== undefined)
				console.log("Native marked text and Unicode commit passed")
				overlay.key("Escape")
				yield* wait(() => browser.state().overlay === null)
				yield* meets((now) => now.closed(surface))
				console.log("Palette interrupted the zoom toast")
				browser.runUserAction("ClearCache", "Ui")
				yield* wait(
					() =>
						toastProbe.startsWith("Cleared Cache") &&
						(toastProbe.includes("check") || toastProbe.includes("reduced")),
				)
				console.log("Native confirmation", toastProbe)
				yield* wait(() => toastProbe.includes("exit") || toastProbe === "hidden")
				if (!plus || !controls) return yield* Effect.die("Missing popover anchors")
				click(plus)
				yield* check("new-menu")
				yield* meets((now) => {
					now.modal(surface)
					now.part(surface, overlay.find("new-menu"), { role: "AXMenu", name: "New" })
					if (!nameOf(now.part(surface, overlay.find("new-menu-row"), { role: "AXMenuItem" })))
						throw new Error("A menu item has no name")
				})
				overlay.key("ArrowUp")
				yield* wait(() => overlay.find("highlighted") !== undefined)
				overlay.key("Enter")
				yield* check("Search or enter URL")
				yield* dismiss()
				console.log("Rune keyboard selection opened the command bar")
				click(controls)
				yield* check("site-popover")
				overlay.click("More Site Controls")
				yield* check("bark-menu")
				if (!browser.state().menu?.x) return yield* Effect.die("Missing Rune menu anchor")
				overlay.key("Escape")
				yield* wait(
					() =>
						overlay.find("bark-menu") === undefined && overlay.find("site-popover") !== undefined,
				)
				overlay.click("site-backdrop")
				yield* wait(() => browser.state().overlay === null)
				browser.runUserAction("ShowSettings", "Ui")
				yield* check("settings")
				yield* check("settings-select")
				// Settings is a sheet too. A reader finds its sections and a switch, and works the switch.
				const toggle = overlay.find("Show sidebar")
				yield* meets((now) => {
					now.modal(surface)
					now.part(surface, overlay.find("Appearance"), {
						role: "AXRadioButton",
						subrole: "AXTabButton",
						name: "Appearance",
					})
					now.part(surface, toggle, {
						role: "AXCheckBox",
						subrole: "AXSwitch",
						name: "Show sidebar",
					})
				})
				yield* act(toggle, "press")
				yield* wait(() => !browser.state().sidebarVisible)
				yield* act(toggle, "press")
				yield* wait(() => browser.state().sidebarVisible && !sidebarTick)
				overlay.key("Escape")
				yield* wait(() => browser.state().overlay === null)
				yield* meets((now) => now.closed(surface))
				console.log("Nested menu, site controls and Settings passed, for a screen reader too")
				yield* checkExtensionPopup(() => extensionButton, click)
				browser.runUserAction("EditTheme", "Ui")
				yield* check("te-popover")
				const previous = grain
				overlay.check("te-dial")
				overlay.step("te-dial")
				yield* wait(() => grain !== previous)
				const next = scheme === "dark" ? "Light" : "Dark"
				overlay.click(next)
				yield* wait(() => scheme === next.toLowerCase())
				yield* dismiss()
				console.log("Theme switched to", scheme, "grain opacity", grain)
				const manifest = yield* Schema.decodeEffect(Schema.fromJsonString(ModManifest))(
					readFileSync(
						join(appDirectory, "../../../../packages/mod-ui/examples/focus/bark.focus.bark.json"),
						"utf8",
					),
				)
				const profile = browser.state().activeProfileId
				const focus = { profile, id: manifest.id }
				const completed = (n: number) =>
					wait(() =>
						browser
							.state()
							.mods.some((m) => m.manifest.id === manifest.id && m.shared === String(n)),
					)
				browser.run({ _tag: "SaveMod", profile, manifest })
				yield* wait(() => logSession !== 0)
				click(logSession)
				yield* completed(1)
				yield* wait(() => compact !== 0 && openFocus !== 0)
				click(compact)
				yield* completed(2)
				console.log("Native sidebar and toolbar mod updated shared state")
				click(openFocus)
				yield* check("Set completed sessions to 1")
				overlay.click("Set completed sessions to 1")
				yield* completed(1)
				yield* check("Actions")
				overlay.click("Actions")
				yield* check("Undo last session")
				overlay.key("ArrowDown")
				overlay.key("Enter")
				yield* completed(0)
				overlay.key("ModActions")
				yield* check("Undo last session")
				overlay.key("Escape")
				yield* wait(() => overlay.find("Undo last session") === undefined)
				overlay.click("Set completed sessions to 2")
				yield* completed(2)
				overlay.key("Escape")
				yield* check("Log session")
				yield* dismiss()
				console.log("Native mod command returned to the new tab widget")
				shortcut("n", 45, "⌃⌥⌘")
				yield* wait(
					() =>
						toolbarId !== undefined &&
						browser.state().littleArcs.some((a) => a.title === pagesName + " · Engine check"),
				)
				if (toolbarId === undefined) return yield* Effect.die("Missing popup toolbar")
				const toolbar = documents.get(toolbarId)
				if (!toolbar) return yield* Effect.die("Missing Rune toolbar")
				yield* wait(() => toolbar.find("little-arc-open") !== undefined)
				const little = toolbarId
				// A Little Arc is a window of its own: its toolbar, then its page.
				yield* meets((now) => {
					now.part(little, toolbar.find("little-arc-open"), { role: "AXButton" })
					if (now.pages.length === 0)
						throw new Error("A reader does not reach the Little Arc's page")
				}, secondaryWindow)
				yield* wait(() => toolbar.find("Log focus session, 2 / 4") !== undefined)
				toolbar.click("Log focus session, 2 / 4")
				yield* completed(3)
				console.log("Little Arc updated the shared mod state")
				toolbar.check("little-arc-open")
				toolbar.click("little-arc-open")
				yield* wait(
					() =>
						browser.state().littleArcs.length === 0 &&
						browser.activeTabId() !== id &&
						browser.activeTabId() !== second,
				)
				const moved = browser.activeTabId()
				const opener = moved && browser.contentsOf(moved)
				if (
					!moved ||
					!opener ||
					(yield* opener.run("document.querySelector('h1').textContent")) !== pagesName
				)
					return yield* Effect.die("Popup lost its page")
				console.log("Little Arc moved its live", pagesName, "page into Rune")
				// A page's feature-sized window (a sign-in) is a window of its own beside the browser's, not a
				// tab, and keeps its opener, which it tells as a sign-in does (WebKit's `Popups.swift`,
				// Chromium's `popups.rs`).
				const untilPage = (code: string) =>
					opener.run(code).pipe(
						Effect.repeat({
							schedule: Schedule.spaced(40),
							until: (value) => value === true,
						}),
						Effect.timeout("5 seconds"),
						Effect.tapError(() =>
							Effect.sync(() => console.error("Timed out waiting for", code)),
						),
					)
				const tabsBefore = browser.state().tabs.length
				const created = yield* opener.run(
					`(()=>{window.popupHeard=null;window.addEventListener("message",(e)=>{window.popupHeard=e.data});window.popupCheck=window.open(location.href,"check","popup,width=460,height=400");return !!window.popupCheck})()`,
					// Pressed as a person presses it: Chromium blocks a window a script opens on its own.
					true,
				)
				if (!created) return yield* Effect.die("Missing feature-sized popup")
				yield* untilPage(
					`window.popupCheck.opener===window && window.popupCheck.document.querySelector('h1')?.textContent===${JSON.stringify(pagesName)}`,
				)
				yield* opener.run(`window.popupCheck.eval('opener.postMessage("signed-in","*")');true`)
				yield* untilPage(`window.popupHeard==="signed-in"`)
				if (browser.state().tabs.length !== tabsBefore)
					return yield* Effect.die("A feature-sized popup opened as a tab")
				yield* opener.run("window.popupCheck.close()")
				yield* untilPage("window.popupCheck.closed")
				console.log("Popup was a window that kept its opener, told it, and closed from script")
				if (pagesName === "Chromium") {
					yield* checkRendererGone(opener.url())
					yield* checkEarlyPopup(opener.url())
				}
				browser.run({ _tag: "MoveTab", id: moved, zone: "Pinned", index: 0 })
				const elsewhere = opener.url().replace("//127.0.0.1:", "//localhost:")
				yield* opener.run(
					`(()=>{const a=document.createElement("a");a.href=${JSON.stringify(elsewhere)};a.target="_blank";document.body.appendChild(a);a.click();return true})()`,
					// Pressed as a person presses it: Chromium blocks a window a script opens on its own.
					true,
				)
				yield* wait(() => browser.state().peek?.title === pagesName + " · Engine check")
				yield* check("peek-card")
				// Peek frames a page over the window: a reader has the frame's buttons and that page alone.
				yield* meets((now) => {
					now.modal(surface)
					now.part(surface, overlay.find("peek-open"), { role: "AXButton" })
					if (now.pages.length !== 1)
						throw new Error("A reader meets " + now.pages.length + " pages in Peek")
				})
				const peek = browser.window.views().find((v) => v.page.url().startsWith(elsewhere))?.page
				if (!peek) return yield* Effect.die("Missing Peek page")
				overlay.click("peek-open")
				yield* wait(
					() =>
						browser.state().peek === null &&
						browser
							.state()
							.tabs.some(
								(t) => t.id === browser.activeTabId() && browser.contentsOf(t.id) === peek,
							),
				)
				// Interrupt the fading Peek immediately. The next overlay must own input.
				click(newTab)
				yield* check("Search or enter URL")
				overlay.key("Escape")
				yield* wait(() => browser.state().overlay === null)
				console.log("Peek promoted the same live page and released input to the palette")
				const source = browser.activeTabId()
				const previousToolbar = toolbarId
				shortcut("n", 45, "⌃⌥⌘")
				yield* wait(
					() =>
						toolbarId !== previousToolbar &&
						browser.state().littleArcs.some((a) => a.title === pagesName + " · Engine check"),
				)
				if (secondaryWindow === undefined || toolbarId === undefined)
					return yield* Effect.die("Missing secondary window")
				const another = documents.get(toolbarId)
				yield* wait(() => another?.find("little-arc-open") !== undefined)
				chrome.send({ op: "maximize", id: secondaryWindow })
				yield* wait(() => browser.state().littleArcs.length === 0 && browser.activeTabId() !== source)
				console.log("Little Arc zoom promoted its page")
				const active = browser.activeTabId()
				const promoted = active && browser.contentsOf(active)
				if (!promoted) return yield* Effect.die("Missing promoted page")
				const thumb = yield* promoted.snapshot(320)
				const capture = yield* promoted.capture
				if (
					Option.isNone(thumb) ||
					thumb.value[0] !== 0xff ||
					thumb.value[1] !== 0xd8 ||
					Option.isNone(capture) ||
					capture.value[0] !== 0x89 ||
					capture.value[1] !== 0x50
				)
					return yield* Effect.die("Expected a JPEG tab snapshot and PNG page capture")
				console.log("Native JPEG snapshot and PNG page capture passed")
				// A link another app opens while Bark is the default browser: the Apple event macOS sends, met by
				// whatever handles it in the native process (`testOpenUrl`). It opens in a Little Arc that draws
				// its toolbar with the page in front of it, and Open in Bark makes that page the front tab.
				const linked = promoted.url().split("#")[0] + "#from-another-app"
				const toolbarBefore = toolbarId
				write(JSON.stringify({ op: "testOpenUrl", id: windowId, url: linked }))
				yield* wait(
					() =>
						toolbarId !== toolbarBefore &&
						browser.state().littleArcs.some((a) => a.url === linked && !a.loading),
				)
				const linkedWindow = secondaryWindow
				const linkedToolbar = toolbarId
				const linkedBar = linkedToolbar === undefined ? undefined : documents.get(linkedToolbar)
				if (linkedWindow === undefined || linkedToolbar === undefined || linkedBar === undefined)
					return yield* Effect.die("A link from another app opened no Little Arc")
				yield* wait(() => linkedBar.find("little-arc-open") !== undefined)
				const linkedPage = stacks.get(linkedWindow)?.find((view) => view !== linkedToolbar)
				if (linkedPage === undefined) return yield* Effect.die("The Little Arc stacked no page")
				yield* ask({
					op: "testWindowDrawn",
					id: linkedWindow,
					surface: linkedToolbar,
					page: linkedPage,
				}).pipe(
					Effect.repeat({ schedule: Schedule.spaced(50), until: (shown) => shown === true }),
					Effect.timeout("10 seconds"),
					Effect.tapError(() =>
						Effect.sync(() => console.error("The Little Arc does not draw its toolbar and page")),
					),
				)
				console.log("A link from another app opened in a Little Arc that drew its toolbar and page")
				linkedBar.click("little-arc-open")
				const front = () => {
					const tab = browser.activeTabId()
					return tab === null ? undefined : browser.contentsOf(tab)
				}
				yield* wait(
					() =>
						browser.state().littleArcs.length === 0 &&
						front()?.id === linkedPage &&
						front()?.url() === linked,
				)
				yield* drawn(front())
				console.log("Open in Bark made the linked Little Arc's page the front tab")
				browser.run({ _tag: "OpenModCommand", ...focus, command: "sessions", detach: true })
				const detached = () =>
					[...documents.values()].find(
						(doc) => doc !== overlay && doc.find("Set completed sessions to 4") !== undefined,
					)
				yield* wait(() => !!detached())
				detached()?.click("Set completed sessions to 4")
				yield* completed(4)
				browser.run({ _tag: "RemoveMod", ...focus })
				console.log("Detached native mod window updated shared state")
				// The checks' tabs close, leaving the one the run started with, for the launcher to see Bark's
				// helpers go back to as many as then.
				const kept =
					browser.state().tabs.find((tab) => tab.id === id) ??
					browser.state().tabs.find((tab) => tab.url === page.url())
				for (const tab of browser.state().tabs)
					if (tab.id !== kept?.id) browser.run(ShellCommand.cases.CloseTab.make({ id: tab.id }))
				// A pinned tab stays listed once closed, asleep: its page is what goes.
				yield* wait(() => browser.state().tabs.every((tab) => tab.id === kept?.id || tab.asleep))
				yield* shellStalls.stop
				yield* nativeStalls.stop
				yield* reportChecked({
					"shell's main thread": yield* shellStalls.read,
					"native main thread": yield* nativeStalls.read,
				})
			}
		}).pipe(
			// What fails once the browser is up is reported as its own errors are (`telemetry.ts`).
			Effect.tapCause((cause) =>
				Cause.hasInterruptsOnly(cause)
					? Effect.void
					: Effect.logError("Bark's browser failed", cause),
			),
			Effect.scoped,
			Effect.provide(runtime),
		)

		/** Quits without a question, saving first when there is a browser to save. */
		const quitUnasked = () => {
			unasked = true
			;(running?.leave ?? quitNow)()
		}
		yield* supervisor.quitsWith(quitUnasked)
		// The documents are this run's: they go with it.
		yield* Effect.addFinalizer(() =>
			Effect.sync(() => {
				for (const doc of documents.values()) doc.dispose()
			}),
		)
		yield* Effect.addFinalizer(() => Effect.sync(chrome.quit))
		return yield* mainLoop.pipe(
			Effect.map((): Outcome => ({ _tag: "Quit" })),
			Effect.raceFirst(
				exit.pipe(
					Effect.flatMap((gone) =>
						Effect.gen(function* () {
							// Gone without being asked to: a crash, reported in the browser before it saves and goes.
							const crash = !stopped && crashed(gone)
							if (crash) reports.exit(gone)
							// However the native process went, what the browser saves on a quit is saved, and what
							// the quit holds for (the crash's report among it) is sent before this run ends.
							const gonePast = running?.quitGone ?? Effect.void
							quitUnasked()
							yield* gonePast
							if (smoke) return yield* Effect.die(describeExit(gone))
							return crash
								? { _tag: "Crashed" as const, exit: gone }
								: { _tag: "Quit" as const }
						}),
					),
				),
			),
		)
	}).pipe(
		Effect.scoped,
		// The run's own native process and its window's appearance; a restart has new ones.
		Effect.provide(Layer.mergeAll(NativeBridge.layer, SystemAppearance.layer)),
	)

/** What the native side's lines do once the browser is up (`mainLoop`). */
interface Running {
	/** What a document that failed twice does: the overlay goes, and a toast says so. */
	readonly showFailure: () => void
	/** Every other quit: the Dock's, the system's, a signal's. */
	readonly leave: () => void
	/** Done once the browser's quit has gone ahead, saving what it was held for (`Desktop.quitGone`). */
	readonly quitGone: Effect.Effect<void>
	/** ⌘Q and the menu's Quit, which the browser may ask about first. */
	readonly askToQuit: () => void
	readonly selectAt: (profile: boolean, index: number) => void
	readonly menuAction: (id: ActionId) => void
	/** A link chosen in a page's menu for a split or a Little Arc (`LinkMenu` in `PageEngine.swift`). */
	readonly openLink: ReturnType<typeof openMenuLink>
	readonly routeSplitDrag: ReturnType<typeof splitDrag>
}

/**
 * Bark on Rune, with the pages of each engine the platform has on the native process's line. The platform
 * entry point provides the engine list through RunePlatform.
 */
export const runRune = (layer: Layer.Layer<RunePlatform>) =>
	Effect.runPromise(
		Effect.gen(function* () {
			const platform = yield* RunePlatform
			const { packaged } = platform
			const address = process.argv[2]
			const start = address && webAddress(address)
			if (address && !start) throw new Error("Expected an HTTP or HTTPS address")
			const ran = yield* Effect.exit(
				Effect.gen(function* () {
					const supervisor = yield* RuneSupervisor
					return yield* supervisor.run((restarted) => launch(restarted, start || undefined))
				}).pipe(
					Effect.scoped,
					Effect.provide(
						Layer.mergeAll(RuneSupervisor.layer, ProfileLock.layer(smoke)).pipe(
							Layer.provideMerge(CrashReports.layer(smoke)),
						),
					),
				),
			)
			if (Exit.isFailure(ran)) {
				// The browser could not start, or failed: said on the console, and by an alert in the installed app,
				// which has no terminal. What failed once it was up was reported in it too (`mainLoop`).
				yield* Effect.logError("Bark failed", ran.cause)
				const profileFailed = Cause.findErrorOption(ran.cause).pipe(
					Option.filter((error) => error instanceof ProfileFailed),
				)
				// A profile another Bark has is said even in a smoke run of the installed app, as it always was.
				if (packaged !== undefined && (!smoke || Option.isSome(profileFailed)))
					platform.alert?.(
						JSON.stringify({
							kind: "Warning",
							message: Option.isSome(profileFailed)
								? "Bark could not open your profile"
								: "Bark quit unexpectedly",
							detail: Option.isSome(profileFailed)
								? profileFailed.value.message
								: (Cause.pretty(ran.cause).split("\n")[0] ?? ""),
							buttons: ["Quit"],
							defaultButton: 0,
							cancelButton: null,
							checkbox: null,
						}),
					)
				process.exitCode = 1
			} else if (ran.value !== undefined) process.exitCode = 1
			if (process.connected) process.disconnect?.()
		}).pipe(Effect.provide(layer)),
	)
