import { ShellCommand } from "@bark/protocol"
import { nativeView } from "./natives.ts"
import type { ExtensionPopup } from "@bark/engine"
import { join } from "node:path"
import { mkdirSync, writeFileSync } from "node:fs"
import { profilePartition, privatePartition } from "./partition.ts"
import { app, session } from "electron"
import { Effect, Layer } from "effect"
import { developmentBrowser } from "../../runtime.ts"
import { Browser } from "../../browser.ts"
import { verifyBrowser } from "../smoke.ts"
import { ElectronDesktop } from "./ElectronDesktop.ts"
import { ElectronEngine } from "./ElectronEngine.ts"

const profile = process.env.BARK_PROFILE_DIR
if (!profile) throw new Error("Missing isolated smoke-test profile")
app.setPath("userData", profile)
const runtime = developmentBrowser().pipe(Layer.provideMerge(Layer.mergeAll(ElectronEngine, ElectronDesktop)))
const start = performance.now()
const verify = Effect.gen(function* () {
	const ui = yield* verifyBrowser(start)
	const browser = yield* Browser
	const fixture = join(profile, "fixture")
	mkdirSync(fixture)
	writeFileSync(
		join(fixture, "manifest.json"),
		JSON.stringify({
			name: "Bark smoke",
			manifest_version: 3,
			version: "1.0",
			action: { default_title: "Smoke action", default_popup: "popup.html" },
		}),
	)
	writeFileSync(join(fixture, "popup.html"), "<title>Smoke popup</title>")
	const extensions = session.fromPartition(profilePartition(browser.session().profile)).extensions
	const { id } = yield* Effect.promise(() => extensions.loadExtension(fixture))
	browser.setExtensionPinned(id, true)
	let opened: ExtensionPopup | undefined
	const stop = browser.onPopup((_, popup) => {
		if (popup.extension === id) {
			opened = popup
			popup.hold()
		}
	})
	while (!(yield* ui.run("document.querySelector('.extension-action')?.title === 'Smoke action'")))
		yield* Effect.sleep(30)
	yield* ui.run("document.querySelector('.extension-action').click();true")
	while (!opened || opened.page.title() !== "Smoke popup" || opened.page.isLoading())
		yield* Effect.sleep(30)
	opened.close()
	stop()
	extensions.removeExtension(id)
	while (yield* ui.run("!!document.querySelector('.extension-action')")) yield* Effect.sleep(30)
	console.log("Electron extension smoke passed: load, pin, title, click, popup and unload")

	const panelFixture = join(profile, "panel")
	mkdirSync(panelFixture)
	writeFileSync(
		join(panelFixture, "manifest.json"),
		JSON.stringify({
			name: "Bark panel",
			manifest_version: 3,
			version: "1.0",
			permissions: ["sidePanel"],
			action: { default_title: "Panel action" },
			side_panel: { default_path: "panel.html" },
		}),
	)
	writeFileSync(join(panelFixture, "panel.html"), "<title>Smoke panel</title>")
	const panel = yield* Effect.promise(() => extensions.loadExtension(panelFixture))
	browser.setExtensionPinned(panel.id, true)
	while (!(yield* ui.run("document.querySelector('.extension-action')?.title === 'Panel action'")))
		yield* Effect.sleep(30)
	const toggle = ui.run("document.querySelector('.extension-action').click();true")
	const panelView = () =>
		browser.window.views().find((view) => view.page.url() === `chrome-extension://${panel.id}/panel.html`)
	yield* toggle
	while (!panelView() || panelView()?.page.isLoading()) yield* Effect.sleep(20)
	const view = panelView()
	if (
		!view ||
		(yield* view.page.run("chrome.sidePanel.getLayout().then(layout => layout.side)")) !== "right"
	)
		return yield* Effect.die("Missing side panel API")
	browser.run(ShellCommand.cases.SetSidebarSide.make({ side: "Right" }))
	const edge = browser.window.contentSize().width - browser.state().sidebarWidth
	const panelBounds = nativeView(view).getBounds()
	if (panelBounds.x + panelBounds.width !== edge)
		return yield* Effect.die("Extension panel overlaps the right sidebar")
	browser.run(ShellCommand.cases.SetSidebarSide.make({ side: "Left" }))
	yield* toggle
	while (!view.page.isDestroyed()) yield* Effect.sleep(20)
	yield* toggle
	while (!panelView()) yield* Effect.sleep(20)
	browser.runUserAction("NewPrivateProfile", "Ui")
	while (!browser.privateOnScreen()) yield* Effect.sleep(15)
	if (panelView() || browser.state().sidePanel !== null)
		return yield* Effect.die("Public side panel visible in private profile")
	const temporary = session.fromPartition(privatePartition(browser.session().profile))
	const listeners = temporary.listenerCount("will-download")
	if (!listeners) return yield* Effect.die("Missing download subscription")
	browser.runUserAction("ClosePrivateProfile", "Ui")
	while (browser.privateOnScreen() || temporary.listenerCount("will-download") >= listeners)
		yield* Effect.sleep(15)
	console.log("Electron private profile released its download listener")
	while (!panelView()) yield* Effect.sleep(20)
	extensions.removeExtension(panel.id)
	while (panelView() || browser.state().sidePanel !== null) yield* Effect.sleep(20)
	console.log("Electron side panel smoke passed: toggle, API, profile switch and unload")
})
Effect.runPromise(verify.pipe(Effect.provide(runtime), Effect.timeout("40 seconds"))).then(
	() => app.exit(0),
	(error) => {
		console.error(error)
		app.exit(1)
	},
)
