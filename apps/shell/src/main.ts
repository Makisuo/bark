import { Effect, Layer } from "effect"
import { app, nativeImage } from "electron"
import { join } from "node:path"
import { Browser } from "./browser.ts"
import { serveControl } from "./control/Control.ts"
import { installMenu } from "./menu.ts"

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

// One browser per profile: a second launch would fight the first over its storage.
if (!app.requestSingleInstanceLock()) app.exit(0)

const Main = Layer.mergeAll(Layer.effectDiscard(installMenu), Layer.effectDiscard(serveControl)).pipe(
	Layer.provide(Browser.layer),
)

Layer.launch(Main).pipe(
	Effect.tapCause((cause) => Effect.logError("Bark stopped", cause)),
	Effect.runFork,
)
