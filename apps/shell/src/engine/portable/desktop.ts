/**
 * The desktop of a portable host (`Desktop`): stand-ins for what its host does not do itself, the paths
 * of its profile, and the app's quit, which the browser may guard and hold.
 */
import { Deferred, Effect, FiberSet, Layer, Option, Stream } from "effect"
import { join } from "node:path"
import { Desktop, DesktopFailed, type DesktopDefinition } from "@bark/engine/desktop"
import { ChromeTransport, events } from "./transport.ts"
import { PortableHost } from "./views.ts"

/** What this desktop does only where its host says so: changing the Dock's icon (`setDockIcon`). */
const DESKTOP_LIMITS = ["AppIcon"] as const

/** The longest a quit waits for what it was asked to hold for (`Desktop.holdQuit`), as Electron's does. */
const QUIT_HOLD = "2 seconds"

/**
 * A host that sends its own quits to the browser rather than quitting: ⌘Q and its menu's Quit to
 * `Browser.requestQuit`, which may ask first, and the Dock's and the system's to `Desktop.quit`. Its quits
 * are guarded (`Desktop.guardQuit`), and "Ask before quitting" works there.
 */
interface HostQuits {
	/** Whether a quit asks the guards: not one on a signal, or after the host has gone, with nobody to answer. */
	readonly asked: () => boolean
	/**
	 * How a quit went, for a host that holds the system's until it knows: `false` when a guard stopped it to
	 * ask, `true` as it goes ahead.
	 */
	readonly answered: (going: boolean) => void
}

/** The installed app a host runs from: its version, and the folder with what it carries (the `bark` it links). */
interface PackagedApp {
	readonly version: string
	readonly resourcesPath: string
}

/**
 * What the host's own desktop does in place of this one's stand-ins, what else it lacks (`unsupported`,
 * added to what this desktop never has), the folder its `downloads` go to when that is not one inside the
 * profile, and how its own `quits` come here, when they do.
 */
export type HostDesktop = Partial<
	Pick<
		DesktopDefinition,
		| "platform"
		| "drawsWindowButtons"
		| "drawsCaption"
		| "revealLabel"
		| "reportsAppResignation"
		| "floatsSidebar"
		| "appearance"
		| "appearanceChanges"
		| "appearanceKnown"
		| "nativeToasts"
		| "animateSidebar"
		| "animateFloatingSidebar"
		| "prefersReducedMotion"
		| "isDefaultBrowser"
		| "makeDefaultBrowser"
		| "defaultBrowserRoute"
		| "setDockIcon"
		| "drawsMenus"
		| "unsupported"
		| "ask"
		| "askNow"
		| "askWithCheckbox"
		| "choose"
		| "pickFile"
		| "share"
		| "writePng"
		| "readText"
		| "openPath"
		| "reveal"
		| "trash"
		| "thumbnail"
		| "pixels"
		| "texture"
		| "memory"
		| "processMemory"
		| "downloadFinished"
		| "holdFrame"
		| "giveFocusBack"
	>
> & {
	readonly downloads?: string
	readonly quits?: HostQuits
	/** The installed app this runs from, when it does (`PackagedApp`); otherwise a run from the workspace. */
	readonly packaged?: PackagedApp
}

/** How often a frame is drawn: as often as a ProMotion display draws. */
const FRAME_MS = 1000 / 120

/** The sidebar's slide on a timer, for a host with no display clock to drive it on (`animateSidebar`). */
const animateOnTimer = (durationMs: number, move: (progress: number) => number) => {
	const start = performance.now()
	const timer = setInterval(() => {
		const progress = Math.min(1, (performance.now() - start) / durationMs)
		move(progress)
		if (progress === 1) clearInterval(timer)
	}, FRAME_MS)
	return () => clearInterval(timer)
}

/** With no native side to build a shader, one with its function in it is let in. */
const standInTexture: DesktopDefinition["texture"] = ({ shader }) =>
	Effect.succeed({
		problem:
			shader === undefined || /\bfn\s+shade\b/.test(shader)
				? null
				: { line: null, message: "write `fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f`" },
		picture: Option.none(),
	})

export const portableDesktop = (host: HostDesktop = {}) =>
	Layer.effect(
		Desktop,
		Effect.gen(function* () {
			const chrome = yield* ChromeTransport
			const { root } = yield* PortableHost
			const runFork = yield* FiberSet.makeRuntime()
			/** The app stopped being the active one (`Desktop.resigned`). */
			const resigned = events<void>()
			const stop = chrome.listen((event) => {
				if (event._tag === "Resigned") resigned.emit(undefined)
			})
			yield* Effect.addFinalizer(() => Effect.sync(stop))
			const quitGuards: Array<() => boolean | "Later"> = []
			/** A guard answered `"Later"`: the host's quit is held, not refused, until it quits or is let go (`releaseQuit`). */
			let waiting = false
			/** A guard is being asked, and released the quit while it was (`releaseQuit`): it is refused. */
			let guarding = false
			let releasedWhileGuarding = false
			const beforeQuit: Array<() => void> = []
			const willQuit: Array<() => void> = []
			const asking: Array<() => void> = []
			/** How many questions are showing (`isAsking`). */
			let questions = 0
			/** Tells what listens (`asking`) that a question is about to show. */
			const aboutToAsk = () => {
				for (const listener of asking) listener()
			}
			/** `question`, told of first (`asking`) and counted while it shows. */
			const counted = <A>(question: () => Effect.Effect<A>) =>
				Effect.suspend(() => {
					aboutToAsk()
					questions++
					return question().pipe(Effect.ensuring(Effect.sync(() => questions--)))
				})
			const held: Array<Effect.Effect<void>> = []
			/** The quit under way has gone ahead, and the host was told. */
			let quitting = false
			const went = yield* Deferred.make<void>()
			const quit = () => {
				const quits = host.quits
				// Another quit while one is under way starts nothing again, and is answered as that one was.
				if (quitting) return quits?.answered(true)
				// Only a host that sends its quits here has anyone to ask: another's guard would stop
				// every quit to ask a question nothing shows.
				if (quits?.asked())
					for (const guard of quitGuards) {
						guarding = true
						releasedWhileGuarding = false
						const asked = guard()
						guarding = false
						const answer = releasedWhileGuarding && asked === "Later" ? false : asked
						if (answer === true) continue
						// Refused: the host is told now. Held: it waits, as a logout waits, keeping its own limit.
						waiting = answer === "Later"
						return waiting ? undefined : quits.answered(false)
					}
				waiting = false
				quitting = true
				for (const listener of beforeQuit) listener()
				for (const listener of willQuit) listener()
				// The host goes now, its windows with it, as the quit is seen to happen at once: what the quit
				// holds for (events and spans sent, writes finished) is the shell's alone, and needs no window.
				// It goes on after, and what ends the shell waits for it (`quitGone`).
				quits?.answered(true)
				chrome.quit()
				const end = () => Deferred.doneUnsafe(went, Effect.void)
				if (held.length === 0) return end()
				runFork(
					Effect.all(held, { concurrency: "unbounded", discard: true }).pipe(
						Effect.timeoutOption(QUIT_HOLD),
						Effect.ensuring(Effect.sync(end)),
					),
				)
			}
			const platform = host.platform ?? process.platform
			return Desktop.of({
				platform,
				drawsWindowButtons: host.drawsWindowButtons ?? platform !== "darwin",
				drawsCaption: host.drawsCaption ?? false,
				revealLabel: host.revealLabel ?? "Show in Folder",
				reportsAppResignation: host.reportsAppResignation ?? false,
				// A host that puts no native page over the UI, as in tests, has nothing to cut.
				floatsSidebar: host.floatsSidebar ?? true,
				path: (name) => (name === "downloads" ? (host.downloads ?? join(root, "Downloads")) : root),
				resourcesPath: host.packaged?.resourcesPath ?? root,
				isPackaged: host.packaged !== undefined,
				version: host.packaged?.version ?? "dev",
				appearance: host.appearance ?? (() => "Light"),
				nativeToasts: host.nativeToasts ?? false,
				animateSidebar: host.animateSidebar ?? animateOnTimer,
				...(host.animateFloatingSidebar && { animateFloatingSidebar: host.animateFloatingSidebar }),
				prefersReducedMotion: host.prefersReducedMotion ?? (() => false),
				appearanceChanges: host.appearanceChanges ?? Stream.empty,
				appearanceKnown: host.appearanceKnown ?? Effect.void,
				resigned: resigned.stream,
				popup: () => {},
				...(host.drawsMenus !== undefined && { drawsMenus: host.drawsMenus }),
				unsupported: [
					...(chrome.uiDevTools ? [] : (["UiDevTools"] as const)),
					...(host.setDockIcon ? [] : DESKTOP_LIMITS),
					...(host.quits ? [] : (["QuitConfirmation"] as const)),
					...(host.readText ? [] : (["ReadClipboard"] as const)),
					...(host.unsupported ?? []),
				],
				choose: host.choose ?? (() => Effect.succeedNone),
				ask: (window, box) =>
					counted(() => (host.ask ? host.ask(window, box) : Effect.succeed(box.cancelButton ?? 0))),
				askNow: (window, box) => {
					aboutToAsk()
					return host.askNow ? host.askNow(window, box) : (box.cancelButton ?? 0)
				},
				askWithCheckbox: (window, box, checkbox) =>
					counted(() =>
						host.askWithCheckbox
							? host.askWithCheckbox(window, box, checkbox)
							: Effect.succeed({ button: box.cancelButton ?? 0, checked: false }),
					),
				pickFile: host.pickFile ?? (() => Effect.succeedNone),
				share: host.share ?? (() => {}),
				writeText: (value) => chrome.send({ op: "clipboard", value, id: 0 }),
				readText: host.readText ?? Effect.succeedNone,
				writePng:
					host.writePng ??
					(() => Effect.fail(new DesktopFailed({ cause: "Clipboard images unavailable" }))),
				openPath: host.openPath ?? (() => {}),
				reveal: host.reveal ?? (() => {}),
				trash: host.trash ?? (() => Effect.fail(new DesktopFailed({ cause: "Trash unavailable" }))),
				downloadFinished: host.downloadFinished ?? (() => {}),
				setDockIcon: host.setDockIcon ?? (() => false),
				thumbnail: host.thumbnail ?? (() => Effect.succeedNone),
				pixels: host.pixels ?? (() => Effect.succeedNone),
				texture: host.texture ?? standInTexture,
				...(host.memory && { memory: host.memory }),
				...(host.processMemory && { processMemory: host.processMemory }),
				...(host.holdFrame && { holdFrame: host.holdFrame }),
				...(host.giveFocusBack && { giveFocusBack: host.giveFocusBack }),
				guardQuit: (guard) => void quitGuards.push(guard),
				releaseQuit: () => {
					if (guarding) releasedWhileGuarding = true
					if (!waiting || quitting) return
					waiting = false
					host.quits?.answered(false)
				},
				asking: (listener) => void asking.push(listener),
				isAsking: () => questions > 0,
				beforeQuit: (listener) => void beforeQuit.push(listener),
				willQuit: (listener) => void willQuit.push(listener),
				holdQuit: (work) => void held.push(work),
				quit,
				quitGone: Deferred.await(went),
				isDefaultBrowser: host.isDefaultBrowser ?? Effect.succeed(false),
				makeDefaultBrowser: host.makeDefaultBrowser ?? Effect.succeed(false),
				defaultBrowserRoute: host.defaultBrowserRoute ?? "Direct",
			})
		}),
	)
