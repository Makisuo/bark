/**
 * The desktop of a portable host (`Desktop`): stand-ins for what its host does not do itself, the paths
 * of its profile, and the app's quit, which the browser may guard and hold.
 */
import { Deferred, Effect, FiberSet, Layer, Stream } from "effect"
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
		| "memory"
		| "processMemory"
		| "downloadFinished"
	>
> & {
	readonly downloads?: string
	readonly quits?: HostQuits
	/** The installed app this runs from, when it does (`PackagedApp`); otherwise a run from the workspace. */
	readonly packaged?: PackagedApp
}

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
			const held: Array<Effect.Effect<void>> = []
			let quitting = false
			/** The quit under way has gone ahead: what it held for is done, and the host was told. */
			let gone = false
			const went = yield* Deferred.make<void>()
			const quit = () => {
				const quits = host.quits
				// Another quit while one is under way starts nothing again, and is answered as that one is:
				// now, if it has gone, and otherwise when it goes, as the host holds one quit at a time.
				if (quitting) return gone ? quits?.answered(true) : undefined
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
				const end = () => {
					gone = true
					quits?.answered(true)
					chrome.quit()
					Deferred.doneUnsafe(went, Effect.void)
				}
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
				...(host.animateSidebar && { animateSidebar: host.animateSidebar }),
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
				popupAppMenu: () => {},
				choose: host.choose ?? (() => Effect.succeedNone),
				ask: host.ask ?? ((_, box) => Effect.succeed(box.cancelButton ?? 0)),
				askNow: host.askNow ?? ((_, box) => box.cancelButton ?? 0),
				askWithCheckbox:
					host.askWithCheckbox ??
					((_, box) => Effect.succeed({ button: box.cancelButton ?? 0, checked: false })),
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
				...(host.memory && { memory: host.memory }),
				...(host.processMemory && { processMemory: host.processMemory }),
				guardQuit: (guard) => void quitGuards.push(guard),
				releaseQuit: () => {
					if (guarding) releasedWhileGuarding = true
					if (!waiting || quitting) return
					waiting = false
					host.quits?.answered(false)
				},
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
