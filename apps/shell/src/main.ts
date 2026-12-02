import { Effect, Layer } from "effect"
import { app, nativeImage } from "electron"
import { join } from "node:path"
import { Browser } from "./browser.ts"
import { installMenu } from "./menu.ts"

app.setName("Bark")

/**
 * Bark's icon in the Dock and the About panel. Run as `electron .`, the app is Electron's own bundle,
 * whose icon macOS shows until this replaces it; a packaged app would carry it in its bundle instead.
 */
const ICON = nativeImage.createFromPath(join(import.meta.dirname, "../../../assets/brand/app-icon.png"))
void app.whenReady().then(() => {
	if (ICON.isEmpty()) return
	app.dock?.setIcon(ICON)
	app.setAboutPanelOptions({
		applicationName: "Bark",
		iconPath: join(import.meta.dirname, "../../../assets/brand/app-icon.png"),
	})
})
// A separate profile (cookies, extensions, history) for development and tests.
if (process.env.BARK_PROFILE_DIR !== undefined) app.setPath("userData", process.env.BARK_PROFILE_DIR)

// One browser per profile: a second launch would fight the first over its storage.
if (!app.requestSingleInstanceLock()) app.exit(0)

const Main = Layer.effectDiscard(installMenu).pipe(Layer.provide(Browser.layer))

Layer.launch(Main).pipe(Effect.runFork)
