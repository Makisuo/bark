import { checkSecurityKey } from "./security-key-smoke.ts"
import type { ExtensionPopup } from "@bark/engine"
import { join } from "node:path"
import { mkdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { profilePartition, privatePartition } from "./partition.ts"
import { app, session } from "electron"
import { Effect, Layer } from "effect"
import { developmentBrowser } from "../../runtime.ts"
import { Browser } from "../../browser.ts"
import { verifyBrowser } from "../smoke.ts"
import { ElectronDesktop } from "./ElectronDesktop.ts"
import { nativeContents } from "./natives.ts"
import { ElectronEngine } from "./ElectronEngine.ts"

const profile = process.env.BARK_PROFILE_DIR
if (!profile) throw new Error("Missing isolated smoke-test profile")
app.setPath("userData", profile)
const runtime = developmentBrowser().pipe(Layer.provideMerge(Layer.mergeAll(ElectronEngine, ElectronDesktop)))
const start = performance.now()
const verify = Effect.gen(function* () {
	const ui = yield* verifyBrowser(start)
	yield* Effect.promise(checkSecurityKey)
	const browser = yield* Browser
	const editor = browser.openTab("about:blank", true, "Today")
	const page = browser.contentsOf(editor)
	if (!page?.isInUse) return yield* Effect.die("Missing page activity observation")
	yield* page.loadAndWait("data:text/html,<textarea></textarea>")
	yield* page.run("document.querySelector('textarea').focus()")
	if (page.isInUse()) return yield* Effect.die("Untouched editor marked busy")
	yield* Effect.promise(() => nativeContents(page).insertText("draft"))
	while (!page.isInUse()) yield* Effect.sleep(10)
	yield* page.loadAndWait("data:text/html,<title>Clean</title>")
	if (page.isInUse()) return yield* Effect.die("Draft protection outlived its document")
	yield* page.run(`(async () => {
		const video = document.body.appendChild(document.createElement("video"))
		video.muted = true
		const canvas = document.createElement("canvas")
		video.srcObject = canvas.captureStream(1)
		canvas.getContext("2d").fillRect(0, 0, 1, 1)
		await video.play()
	})()`)
	while (!page.isInUse()) yield* Effect.sleep(10)
	yield* page.run("document.querySelector('video').pause()")
	while (page.isInUse()) yield* Effect.sleep(10)
	browser.close(editor)
	console.log("Electron tab activity smoke passed: trusted edit, navigation and muted playback")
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

	// Pages still send Chrome's client hints, and an extension's `chrome.webRequest` and
	// `declarativeNetRequest` still work beside them: Electron turns both off in a session that has a
	// `session.webRequest` listener (`client-hints.ts`).
	const heard: Array<{ path: string; hints: string | undefined; rule: string | undefined }> = []
	const server = createServer((request, response) => {
		const headers = request.headers
		heard.push({
			path: request.url ?? "",
			hints: headers["sec-ch-ua"]?.toString(),
			rule: headers["x-bark-smoke"]?.toString(),
		})
		response.setHeader("content-type", "text/html")
		response.end("<title>Hints</title>")
	})
	const port = yield* Effect.promise(
		() =>
			new Promise<number>((resolve) =>
				server.listen(0, "127.0.0.1", () => {
					const address = server.address()
					resolve(typeof address === "object" && address !== null ? address.port : 0)
				}),
			),
	)
	const requestsFixture = join(profile, "requests")
	mkdirSync(requestsFixture)
	writeFileSync(
		join(requestsFixture, "manifest.json"),
		JSON.stringify({
			name: "Bark requests",
			manifest_version: 3,
			version: "1.0",
			permissions: ["webRequest", "declarativeNetRequest"],
			host_permissions: ["<all_urls>"],
			background: { service_worker: "worker.js" },
		}),
	)
	// The worker reports what it heard to the page's server, by a request of its own that it does not see.
	writeFileSync(
		join(requestsFixture, "worker.js"),
		`const report = (event, url) => { if (new URL(url).pathname === "/hints") fetch(new URL("/heard/" + event, url)) }
		chrome.webRequest.onBeforeSendHeaders.addListener(({ url }) => report("onBeforeSendHeaders", url), { urls: ["<all_urls>"] })
		chrome.webRequest.onHeadersReceived.addListener(({ url }) => report("onHeadersReceived", url), { urls: ["<all_urls>"] })
		chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [1], addRules: [{ id: 1, priority: 1,
			action: { type: "modifyHeaders", requestHeaders: [{ header: "x-bark-smoke", operation: "set", value: "rule" }] },
			condition: { urlFilter: "/hints", resourceTypes: ["main_frame"] } }] }).then(() => fetch("http://127.0.0.1:${port}/heard/ready"))`,
	)
	const requests = yield* Effect.promise(() => extensions.loadExtension(requestsFixture))
	const ownSession = session.fromPartition(profilePartition(browser.session().profile))
	// Electron starts the worker as the extension loads; asked again it may answer that it failed.
	yield* Effect.tryPromise(() => ownSession.serviceWorkers.startWorkerForScope(requests.url)).pipe(
		Effect.ignore,
	)
	if (
		browser
			.session()
			.extensions.list()
			.some(({ name }) => name === "Bark Client Hints")
	)
		return yield* Effect.die("Bark's client hints extension listed as the user's")
	const until = (wanted: ReadonlyArray<string>) =>
		Effect.gen(function* () {
			while (!wanted.every((path) => heard.some((each) => each.path === path))) yield* Effect.sleep(30)
		}).pipe(
			Effect.timeoutOrElse({
				duration: "10 seconds",
				orElse: () => Effect.die(`Extension requests not heard: ${JSON.stringify(heard)}`),
			}),
		)
	// Its listeners and rule are in place once it says so.
	yield* until(["/heard/ready"])
	const hintsTab = browser.openTab(`http://127.0.0.1:${port}/hints`, true, "Today")
	yield* until(["/hints", "/heard/onBeforeSendHeaders", "/heard/onHeadersReceived"])
	const load = heard.find((each) => each.path === "/hints")
	if (load?.hints === undefined) return yield* Effect.die("Page load without client hints")
	if (load.rule !== "rule") return yield* Effect.die("Extension's declarativeNetRequest rule not applied")
	browser.close(hintsTab)
	extensions.removeExtension(requests.id)
	console.log(
		"Electron extension requests smoke passed: client hints, declarativeNetRequest and webRequest events",
	)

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
	yield* toggle
	while (!view.page.isDestroyed()) yield* Effect.sleep(20)
	yield* toggle
	while (!panelView()) yield* Effect.sleep(20)
	browser.runUserAction("NewPrivateProfile", "Ui")
	while (!browser.privateOnScreen()) yield* Effect.sleep(15)
	if (panelView() || browser.state().sidePanel !== null)
		return yield* Effect.die("Public side panel visible in private profile")
	// The Private profile, which borrows the extensions, gets its hints the same way.
	const privateTab = browser.openTab(`http://127.0.0.1:${port}/private`, true, "Today")
	yield* until(["/private"])
	if (heard.find((each) => each.path === "/private")?.hints === undefined)
		return yield* Effect.die("Private page load without client hints")
	browser.close(privateTab)
	server.close()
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
