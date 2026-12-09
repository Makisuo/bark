import * as NodeServices from "@effect/platform-node/NodeServices"
import { Cause, Effect, Layer } from "effect"
import { app, crashReporter, dialog, nativeImage } from "electron"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Arc } from "./arc-import.ts"
import { Chromium } from "./chromium-import.ts"
import { ArchiveStore } from "./archive.ts"
import { Browser } from "./browser.ts"
import { serveControl } from "./control/Control.ts"
import { CommandLineTool } from "./cli-install.ts"
import { ElectronDesktop } from "./engine/electron/ElectronDesktop.ts"
import { ElectronEngine } from "./engine/electron/ElectronEngine.ts"
import { makeGate, MAX_STRAYS, STARTUP_LOG, startupFailureMessage } from "./failures.ts"
import { quitWithoutAsking } from "./engine/electron/quitting.ts"
import { Feedback } from "./feedback.ts"
import { GitHub } from "./github.ts"
import { Haptics } from "./haptics.ts"
import { IncomingLinks, listenForLinks } from "./links.ts"
import { installMenu } from "./menu.ts"
import { Storage } from "./storage.ts"
import { Telemetry, TelemetryExport } from "./telemetry.ts"
import { Updater } from "./updater.ts"
import { chromeUserAgent } from "./user-agent.ts"

app.setName("Bark")
// The session's user agent reaches the main frame's `navigator.userAgent` only: a cross-site frame, such as
// Cloudflare's Turnstile, runs in its own process with the app's, and turns away a user agent other than the one
// its requests send.
app.userAgentFallback = chromeUserAgent(app.userAgentFallback)

/**
 * Logs a failure that escaped everything else (`failures.ts`). Until the browser is up it goes to the
 * console; then through the browser's logger, which reports it when the user shares usage.
 */
let logStray = (what: string, cause: Cause.Cause<never>) => Effect.runSync(Effect.logError(what, cause))
const strays = makeGate(MAX_STRAYS)
/** BOUNDARY: whatever was thrown or rejected with. */
const stray = (what: string, error: unknown) => {
	if (!strays()) return
	try {
		logStray(what, Cause.die(error))
	} catch {
		// Logging it failed too: there is nothing left to tell, and throwing here would end the process.
	}
}
process.on("uncaughtException", (error) => stray("Uncaught exception", error))
process.on("unhandledRejection", (reason) => stray("Unhandled rejection", reason))
const logStrays = Effect.gen(function* () {
	const runFork = Effect.runForkWith(yield* Effect.context<never>())
	logStray = (what, cause) => void runFork(Effect.logError(what, cause))
})

/**
 * Bark could not start: says so in a dialog, with where the details were written, and exits, rather than
 * running on with no window.
 */
const failToStart = (details: string) => {
	let log: string | undefined = join(app.getPath("logs"), STARTUP_LOG)
	try {
		mkdirSync(app.getPath("logs"), { recursive: true })
		writeFileSync(log, `${new Date().toISOString()}\n${details}\n`)
	} catch {
		log = undefined
	}
	dialog.showErrorBox("Bark could not start", startupFailureMessage(log))
	app.exit(1)
}

/**
 * Bark's icon in the Dock and the About panel. Run as `electron .`, the app is Electron's own bundle,
 * whose icon macOS shows until this replaces it; a packaged app would carry it in its bundle instead.
 */
const ICON_PATH = join(import.meta.dirname, "../../../assets/brand/app-icon.png")
const ICON = nativeImage.createFromPath(ICON_PATH)
void app
	.whenReady()
	.then(() => {
		// Bark's own version (from `package.json`) rather than Electron's, which the panel shows otherwise.
		const about: Electron.AboutPanelOptionsOptions = {
			applicationName: "Bark",
			applicationVersion: app.getVersion(),
			version: `Chromium ${process.versions.chrome}`,
			copyright: `© ${new Date().getFullYear()} Bark`,
		}
		if (!ICON.isEmpty()) {
			app.dock?.setIcon(ICON)
			about.iconPath = ICON_PATH
		}
		app.setAboutPanelOptions(about)
	})
	.catch((error: unknown) => stray("Setting Bark's icon and About panel", error))
// A separate profile (cookies, extensions, history) for development and tests.
if (process.env.BARK_PROFILE_DIR !== undefined) app.setPath("userData", process.env.BARK_PROFILE_DIR)

// A native crash, Bark's own or one of its processes', leaves a minidump in the profile's `Crashpad` folder
// to look at; nothing is uploaded. That a process went is reported, without the dump (`processGoneUsage`).
crashReporter.start({ uploadToServer: false })

// Before anything else: the link another app launched Bark to open arrives before the app is ready.
const links = listenForLinks(process.argv)

// One browser per profile: a second launch would fight the first over its storage.
if (!app.requestSingleInstanceLock()) app.exit(0)

/**
 * Asked to stop (`kill`, Ctrl+C), quit as the menu's Quit does, without asking about downloads in progress:
 * nobody may be there to answer. A quit that has not finished in a few seconds exits anyway: a half-quit
 * Bark would keep its profile while another one starts in it.
 */
const QUIT_DEADLINE_MS = 5_000
let quitting = false
/** Starts the deadline, once; gives whether this call started it. */
const startQuitDeadline = () => {
	if (quitting) return false
	quitting = true
	setTimeout(() => app.exit(0), QUIT_DEADLINE_MS)
	return true
}
for (const signal of ["SIGTERM", "SIGINT"] as const)
	process.on(signal, () => {
		if (startQuitDeadline()) quitWithoutAsking()
	})
// A quit from the app starts the deadline once its windows have closed, after any `beforeunload` Stay.
app.on("will-quit", startQuitDeadline)

/**
 * The web engine the browser runs on, and the desktop it runs in: Chromium and macOS, by way of Electron.
 * The browser and the control server reach them only as `Engine` and `Desktop` (`engine/`), so another
 * engine is another pair of layers here.
 */
const Platform = Layer.mergeAll(ElectronEngine, ElectronDesktop)

const Main = Layer.mergeAll(
	Layer.effectDiscard(installMenu),
	Layer.effectDiscard(serveControl),
	Layer.effectDiscard(logStrays),
).pipe(
	Layer.provide(Browser.layer),
	Layer.provide(ArchiveStore.layer),
	Layer.provideMerge(
		Layer.mergeAll(
			Arc.layer,
			Chromium.layer,
			CommandLineTool.layer,
			Feedback.layer,
			GitHub.layer,
			Haptics.layer,
			IncomingLinks.layer(links),
			Updater.layer,
		),
	),
	// Under every service that logs or traces, so what they do is exported (`telemetry.ts`).
	Layer.provide(TelemetryExport),
	Layer.provideMerge(Telemetry.layer),
	Layer.provideMerge(Storage.layer),
	Layer.provideMerge(Layer.mergeAll(NodeServices.layer, Platform)),
)

// Building the layers is starting Bark: a failure there (not a quit, which interrupts) is one to start.
Layer.launch(Main).pipe(
	Effect.tapCause((cause) =>
		Cause.hasInterruptsOnly(cause)
			? Effect.void
			: Effect.logError("Bark could not start", cause).pipe(
					Effect.andThen(Effect.sync(() => failToStart(Cause.pretty(cause)))),
				),
	),
	Effect.runFork,
)
