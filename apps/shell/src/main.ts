import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, Layer } from "effect"
import { app, crashReporter, nativeImage } from "electron"
import { join } from "node:path"
import { Arc } from "./arc-import.ts"
import { ArchiveStore } from "./archive.ts"
import { Browser } from "./browser.ts"
import { serveControl } from "./control/Control.ts"
import { CommandLineTool } from "./cli-install.ts"
import { ElectronDesktop } from "./engine/electron/ElectronDesktop.ts"
import { ElectronEngine } from "./engine/electron/ElectronEngine.ts"
import { quitWithoutAsking } from "./engine/electron/quitting.ts"
import { GitHub } from "./github.ts"
import { Haptics } from "./haptics.ts"
import { IncomingLinks, listenForLinks } from "./links.ts"
import { installMenu } from "./menu.ts"
import { Storage } from "./storage.ts"
import { Telemetry, TelemetryExport } from "./telemetry.ts"
import { Updater } from "./updater.ts"

app.setName("Bark")

/**
 * Bark's icon in the Dock and the About panel. Run as `electron .`, the app is Electron's own bundle,
 * whose icon macOS shows until this replaces it; a packaged app would carry it in its bundle instead.
 */
const ICON_PATH = join(import.meta.dirname, "../../../assets/brand/app-icon.png")
const ICON = nativeImage.createFromPath(ICON_PATH)
void app.whenReady().then(() => {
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
const quit = () => {
	if (quitting) return
	quitting = true
	setTimeout(() => app.exit(0), QUIT_DEADLINE_MS)
	quitWithoutAsking()
}
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, quit)
// A quit the browser stopped to ask about downloads (`Desktop.guardQuit`) has not started yet.
app.on("before-quit", (event) => {
	if (!quitting && !event.defaultPrevented) {
		quitting = true
		setTimeout(() => app.exit(0), QUIT_DEADLINE_MS)
	}
})

/**
 * The web engine the browser runs on, and the desktop it runs in: Chromium and macOS, by way of Electron.
 * The browser and the control server reach them only as `Engine` and `Desktop` (`engine/`), so another
 * engine is another pair of layers here.
 */
const Platform = Layer.mergeAll(ElectronEngine, ElectronDesktop)

const Main = Layer.mergeAll(Layer.effectDiscard(installMenu), Layer.effectDiscard(serveControl)).pipe(
	Layer.provide(Browser.layer),
	Layer.provide(ArchiveStore.layer),
	Layer.provideMerge(
		Layer.mergeAll(
			Arc.layer,
			CommandLineTool.layer,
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

Layer.launch(Main).pipe(
	Effect.tapCause((cause) => Effect.logError("Bark stopped", cause)),
	Effect.runFork,
)
