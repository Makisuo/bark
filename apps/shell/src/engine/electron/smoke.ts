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
	browser.runUserAction("NewPrivateProfile", "Ui")
	while (!browser.privateOnScreen()) yield* Effect.sleep(15)
	const temporary = session.fromPartition(privatePartition(browser.session().profile))
	const listeners = temporary.listenerCount("will-download")
	if (!listeners) return yield* Effect.die("Missing download subscription")
	browser.runUserAction("ClosePrivateProfile", "Ui")
	while (browser.privateOnScreen() || temporary.listenerCount("will-download") >= listeners)
		yield* Effect.sleep(15)
	console.log("Electron private profile released its download listener")
})
Effect.runPromise(verify.pipe(Effect.provide(runtime), Effect.timeout("40 seconds"))).then(
	() => app.exit(0),
	(error) => {
		console.error(error)
		app.exit(1)
	},
)
