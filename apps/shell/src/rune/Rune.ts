import { helperProcess } from "@bark/ui/rune/HelperProcess"
import { appDirectory } from "../app-directory.ts"
import { ProfileFailed, ProfileLock } from "./profile.ts"
import { RuneHandoff } from "./Handoff.ts"
import { webAddress } from "../web-address.ts"
import { capsuleMaterial } from "@bark/ui/rune/BarkDesign"
import { runeDocument } from "@bark/ui/rune/Document"
import { nativeTexture } from "./Desktop.ts"
import { pictureResources } from "@bark/ui/rune/Pictures"
import {
	type ActionId,
	type BrowserState,
	linkPreviewFill,
	linkPreviewWords,
	ShellCommand,
} from "@bark/protocol"
import { toastHasCheck, wordsOf } from "@bark/ui/Toast"
import type { Input } from "@bark/ui/rune/Host"
import { splitDrag } from "@bark/ui/rune/SplitDrag"
import { join } from "node:path"
import { homedir } from "node:os"
import { SystemAppearance } from "./Appearance.ts"
import { paintEnvironment, themePaint } from "@bark/ui/rune/Styles"
import { blendedColors, shownTheme } from "@bark/ui/theme"
import { Desktop } from "@bark/engine/desktop"
import { Channel } from "@bark/protocol/channels"
import { Cause, Effect, Exit, FiberSet, Layer, Option } from "effect"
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
import { bridgeFrom, ShellBridge, type DocumentChannels } from "@bark/ui/ShellBridge"
import { encodeLine } from "@bark/ui/rune/Wire"
import { mountShell } from "@bark/ui/rune/Shell"
import { Browser } from "../browser.ts"
import { serveControl } from "../control/Control.ts"
import { BlockingLists } from "../blocking/content-blocking.ts"
import { emptyImports } from "../engine/trial/empty-imports.ts"
import { developmentBrowser } from "../runtime.ts"
import { SyncHost } from "../sync/host.ts"
import { nativeLayers } from "../engine/portable/platform.ts"
import type { ChromeTransportDefinition } from "../engine/portable/transport.ts"
import { encodeChromeCommand, encodeHostCommand, type HostCommand } from "./HostCommands.ts"
import { openMenuLink } from "../menu-link.ts"
import { NativeBridge } from "./NativeBridge.ts"
import { connectEngine, RuneEngines, RunePlatform } from "./Platform.ts"
import { smoke } from "../engine/trial/window.ts"
import { headless } from "../env.ts"
import { SmokeSeam, type SmokeProbe } from "./SmokeSeam.ts"

/** How many times a minute the native side is sent a whole tree after losing a patch. */
const RESYNCS = 3
/**
 * One run of the browser on a native process of its own, until the browser quits or the process goes.
 * `restarted` when the last one crashed: the browser comes back as it was saved.
 */
const launch = (restarted: boolean, start: URL | undefined) =>
	Effect.gen(function* () {
		/** A smoke run's checks, which only its entry point provides (`SmokeSeam`). */
		const seam = yield* Effect.serviceOption(SmokeSeam)
		const platform = yield* RunePlatform
		const { binary, incoming } = platform
		const engines = yield* RuneEngines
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
		const sendHost = (command: HostCommand) => {
			const line = encodeHostCommand(command)
			if (line !== undefined) write(line)
		}
		const slide = (
			line: "sidebar" | "floating",
			duration: number,
			move: (progress: number) => number,
		) => {
			const generation = ++slideId
			const clock = (ms: number) => {
				if (windowId !== undefined)
					sendHost({ op: "sidebarClock", id: windowId, generation, duration: ms })
			}
			const tick = (progress: number) => {
				const left = move(progress)
				if (progress < 1 || line === "floating")
					write(
						encodeLine(
							line === "sidebar" ? { _tag: "Sidebar", left } : { _tag: "Floating", left },
						),
					)
			}
			sidebarTick = tick
			tick(0)
			clock(duration)
			return () => {
				if (sidebarTick !== tick) return
				sidebarTick = undefined
				clock(0)
				if (line === "sidebar") write(encodeLine({ _tag: "Sidebar", left: null }))
			}
		}
		let windowId: number | undefined
		let overlayId: number | undefined
		let toolbarId: number | undefined
		let input: ((event: typeof Input.Type) => boolean) | undefined
		/** Takes what the native process said that is the shell's; the rest is the page engine's. */
		const heard = (said: RuneLine) => {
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
				ExtensionButton: ({ id }) => running?.openExtension(id),
				Link: ({ place, page, address }) => running?.openLink(place, page, address),
				Motion: ({ reduce }) => {
					reduceMotion = reduce
				},
				// What the native side says only to a smoke run's checks (`probe`).
				Toast: () => {},
				Hovered: () => {},
				Ax: () => {},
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
			probe?.heard(said)
		}
		const { exit, write, dispatch, listen, ask } = native
		/** Resolve each registration for this launch, with the default engine first. */
		const [browserEngine, ...otherEngines] = engines
		const browserPages = connectEngine(browserEngine, native, profile.directory)
		const otherPages = otherEngines.map((engine) => connectEngine(engine, native, profile.directory))
		/** The smoke run's checks of this run, when it is one. */
		const probe: SmokeProbe | undefined = Option.getOrUndefined(seam)?.attach({
			binary,
			write,
			ask,
			send: (cmd) => chrome.send(cmd),
			document: (id) => documents.get(id),
			documents: () => documents.entries(),
			windowId: () => windowId,
			overlayId: () => overlayId,
			toolbarId: () => toolbarId,
			input: (event) => input?.(event) ?? false,
			sliding: () => sidebarTick !== undefined,
			browserEngine: browserPages,
			otherEngines: otherPages,
		})
		yield* native.hear(heard)

		/** Tells the native process, which may be holding the system's quit, how it went (`terminate`). */
		const answerQuit = (going: boolean) => {
			if (windowId !== undefined) sendHost({ op: "terminate", id: windowId, value: going })
		}
		/** The native process was asked to go: its exit is no crash. */
		let stopped = false
		const quitNow = () => {
			answerQuit(true)
			chrome.quit()
		}
		/** The shell's own tree, for sending again (`resync`). */
		let shell: Effect.Success<ReturnType<typeof mountShell>> | undefined
		/** A native side that keeps losing patches is not sent the tree again and again. */
		const resyncs = budget(RESYNCS, RESTART_WINDOW_MS)
		const resync = (send: () => void) => {
			if (resyncs(Date.now())) send()
			else reports.stray("Rune keeps losing patches", new Error("No more snapshots sent this minute"))
		}

		// The main surface has an identity for the state publisher and command checks.
		let main: number | undefined
		let receiveState: Parameters<DocumentChannels["onState"]>[0] | undefined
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
			if (!platform.capabilities.nativeChrome) return
			const scheme = shownTheme(state).backdrop.scheme
			if (windowId === undefined || scheme === lastScheme) return
			lastScheme = scheme
			sendHost({ op: "scheme", id: windowId, dark: scheme === "Dark" })
		}
		/**
		 * The link preview, which the host draws beside the toast so the link under it stays the page's
		 * (`LinkPreview.swift`): its words, the space's darkened colour and the page's frame, or nothing.
		 */
		let lastLinkPreview = ""
		const presentLinkPreview = (state: BrowserState) => {
			if (!platform.capabilities.nativeChrome || windowId === undefined) return
			const preview = state.linkPreview
			const next = encodeHostCommand(
				preview === null
					? { op: "linkPreview", id: windowId }
					: {
							op: "linkPreview",
							id: windowId,
							...linkPreviewWords(preview),
							material: capsuleMaterial("bark.linkCapsule"),
							dark: shownTheme(state).backdrop.scheme === "Dark",
							fill: linkPreviewFill(blendedColors(shownTheme(state).backdrop)[0]),
							...preview.frame,
						},
			)
			if (next !== undefined && next !== lastLinkPreview) {
				write(next)
				lastLinkPreview = next
			}
		}
		let lastToast = ""
		let leaving = false
		const presentToast = (state: BrowserState) => {
			if (!platform.capabilities.nativeChrome || windowId === undefined || overlayId === undefined)
				return
			const toast = state.toast
			const base = { op: "toast" as const, id: windowId, overlay: overlayId }
			if (!toast) {
				const interrupt = state.overlay !== null
				if (lastToast || (interrupt && leaving)) {
					sendHost({ ...base, interrupt })
					leaving = !interrupt
					lastToast = ""
				}
				return
			}
			const { text, glyph } = wordsOf(toast, state.platform === "darwin")
			// The toast's colours: the theme's inks on the site surface.
			const paint = themePaint(paintEnvironment(state))
			const next = encodeHostCommand({
				...base,
				serial: toast.id,
				material: capsuleMaterial("bark.toastPill"),
				zoom: toast.zoom ?? null,
				text,
				glyph,
				dark: paint.scheme === "dark",
				// No tick on a toast that says something failed, or that asks for a key (Use Both's).
				failed: !toastHasCheck(toast.kind),
				ink: paint["ink-text"],
				muted: paint["ink-muted"],
				accent: paint["ink-accent"],
				palette: paint["ink-palette"],
				top: paint.sheet,
				bottom: paint["sheet-end"],
				rim: paint.rim,
				edge: paint.edge,
			})
			if (next !== undefined && next !== lastToast) {
				write(next)
				lastToast = next
			}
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
			write(encodeLine({ _tag: "Patch", patch }))
			probe?.picturePatch(patch)
		})
		const chrome: ChromeTransportDefinition = {
			translucency: platform.capabilities.translucency,
			supportsSight: platform.capabilities.supportsSight,
			listen,
			quit() {
				stopped = true
				native.quit()
			},
			send(cmd) {
				sendNative(cmd)
				probe?.sent(cmd)
			},
		}
		/** What the browser's commands do on the native side. */
		const sendNative: ChromeTransportDefinition["send"] = (cmd) => {
			if (cmd.op === "resource") return void pictures.receive(cmd.id, cmd.mime, cmd.data)
			if (cmd.op === "ui") {
				const { id, query } = cmd
				documents.get(id)?.mount(query)
				dispatch({ _tag: "Finish", id })
				return
			}
			if (cmd.op === "window" && cmd.role === "main") windowId = cmd.id
			if (cmd.op === "createUi") {
				const id = cmd.id
				if (cmd.role === "overlay") overlayId = id
				if (cmd.role === "little") toolbarId = id
				if (cmd.role === "main") main = id
				else {
					sendHost({ op: "surface", id, role: cmd.role })
					documents.set(
						id,
						runeDocument(
							id,
							write,
							(channel, payload) => dispatch({ _tag: "Message", id, channel, payload }),
							probe?.observeDocument(id),
							helperProcess(appDirectory),
							pictures.stream((patch) => write(encodeLine({ _tag: "Surface", id, patch }))),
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
			const writeChrome = (command: Parameters<ChromeTransportDefinition["send"]>[0]) => {
				const line = encodeChromeCommand(command)
				if (line !== undefined) write(line)
			}
			const doc = documents.get(cmd.id)
			if (doc) {
				if (cmd.op === "message") return doc.message(cmd.channel, cmd.payload)
				if (cmd.op === "bounds") doc.resize(cmd.rect)
				if (cmd.op === "dispose") {
					doc.dispose()
					documents.delete(cmd.id)
				}
				return writeChrome(cmd)
			}
			if (cmd.id === main) {
				if (cmd.op === "message" && cmd.channel === Channel.state) receiveState?.(cmd.payload)
				// The shell has no view of its own to focus: its keys arrive through the window's.
				if (cmd.op === "focus" && windowId !== undefined) sendHost({ op: "focusShell", id: windowId })
				return
			}
			// The main Rune layer is the window background. The host composites the remaining
			// native panels and website views in their requested order above it.
			if (cmd.op === "stack" && main !== undefined) {
				const pages = cmd.pages.slice(cmd.pages.indexOf(main) + 1)
				return writeChrome({ ...cmd, pages })
			}
			writeChrome(cmd)
		}
		const runtime = developmentBrowser(
			"about:blank",
			smoke ? { ...emptyImports, blockingLists: BlockingLists.offline } : undefined,
			incoming,
			platform.updater,
		).pipe(
			// Only hosts with a secure key store provide sync.
			Layer.provide(
				smoke || headless || !platform.security?.sync
					? Layer.empty
					: Layer.succeed(SyncHost, platform.security.sync(ask)),
			),
			Layer.provideMerge(
				nativeLayers({
					chrome,
					// A smoke run leaves nothing outside its own folder, where WebKit's stores are. Chromium's are in
					// it, and on disk they run extensions: in memory Chromium turns them off, as in Incognito.
					host: {
						root: profile.directory,
						persistent: !smoke,
						persistentUnderRoot: smoke,
						idStep: 1,
					},
					engines: [browserPages, ...otherPages],
					// The platform's secret store's; a smoke run keeps nothing past its end and never asks it, and a
					// headless one never asks it either, since its prompt would be the person's to answer.
					...(!smoke &&
						!headless &&
						platform.security?.cookieKey && {
							cookieKey: platform.security.cookieKey(profile.directory),
						}),
					desktop: {
						drawsMenus: true,
						...(platform.packaged && { packaged: platform.packaged }),
						...(process.env.BARK_PROFILE_DIR === undefined && {
							downloads: join(homedir(), "Downloads"),
						}),
						// Headless, as a smoke run, nobody is there to answer the host's own questions.
						...platform.desktop(native, () => attached, smoke || headless),
						texture: nativeTexture(native.ask),
						...(!smoke &&
							platform.capabilities.holdsQuit && {
								quits: { asked: () => !unasked, answered: answerQuit },
							}),
						prefersReducedMotion: () => reduceMotion,
						...(platform.capabilities.sidebarClock && {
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
			const routeSplitDrag = yield* splitDrag(
				() => browser.state(),
				(command) => browser.run(command),
				(point) => {
					shell?.overPage(point !== null)
					if (overlayId !== undefined) documents.get(overlayId)?.splitPointer(point)
				},
				browser.onChange,
			)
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
						openExtension: browser.openExtension,
						routeSplitDrag,
					}
				}),
				() =>
					Effect.sync(() => {
						running = undefined
					}),
			)
			// The window says how the system looks as it attaches, before it can draw anything: the first
			// picture is in the right scheme, rather than Light until the report comes.
			yield* appearance.known
			shell = input = yield* mountShell((patch) => {
				write(encodeLine({ _tag: "Patch", patch }))
				primaryPictures.patch(patch)
				probe?.shellPatch(patch)
			}, helperProcess(appDirectory)).pipe(Effect.provideService(ShellBridge, bridge))
			// A smoke run's checks take the place of the browser's own start, and end the run.
			if (probe) return yield* probe.run
			// A browser started again after a crash has its tabs back, the address among them.
			if (start && !restarted) {
				const id = browser.activeTabId()
				const page = id && browser.contentsOf(id)
				if (page && page.url() === "about:blank") page.load(start.href)
				else browser.openTab(start.href, true, "Today")
			}
			// A link that launched Bark has opened its Little Arc in front of the window, which was shown first.
			const { overlay, littleArcs } = browser.state()
			if (overlay?._tag !== "Intro" && littleArcs.length === 0) browser.window.activate()
			return yield* Effect.never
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
		// After an update's restart the old Bark may still have the profile: the window opens meanwhile.
		return yield* profile.ready.pipe(
			Effect.flatMap((ours) => (ours ? mainLoop : Effect.void)),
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
	/** An extension chosen in the Extensions menu. */
	readonly openExtension: (id: string) => void
	/** A link chosen in a page's menu for a split or a Little Arc (`LinkMenu` in `PageEngine.swift`). */
	readonly openLink: ReturnType<typeof openMenuLink>
	readonly routeSplitDrag: Effect.Success<ReturnType<typeof splitDrag>>
}

/**
 * Bark on Rune, with the pages of each engine the platform has on the native process's line. The platform
 * entry point provides the engine list through RuneEngines. A smoke run's entry point also gives its
 * checks (`SmokeSeam`), which run in place of the browser's own start.
 */
export const runRune = (layer: Layer.Layer<RunePlatform | RuneEngines>, checks?: Layer.Layer<SmokeSeam>) =>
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
						Layer.mergeAll(
							RuneSupervisor.layer,
							ProfileLock.layer(smoke).pipe(Layer.provideMerge(RuneHandoff.layer)),
							checks ?? Layer.empty,
						).pipe(Layer.provideMerge(CrashReports.layer(smoke))),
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
				// A profile another Bark has is said even in a smoke run of the installed app, as it always was,
				// but never in headless mode where no interactive dialog can be dismissed.
				if (!headless && packaged !== undefined && (!smoke || Option.isSome(profileFailed)))
					platform.alert?.({
						kind: "Warning",
						message: Option.isSome(profileFailed)
							? "Bark could not open your profile"
							: "Bark quit unexpectedly",
						detail: Option.isSome(profileFailed)
							? profileFailed.value.message
							: (Cause.pretty(ran.cause).split("\n")[0] ?? ""),
						buttons: ["Quit"],
						defaultButton: 0,
					})
				process.exitCode = 1
			} else if (ran.value !== undefined) process.exitCode = 1
			if (process.connected) process.disconnect?.()
		}).pipe(Effect.provide(layer)),
	)
