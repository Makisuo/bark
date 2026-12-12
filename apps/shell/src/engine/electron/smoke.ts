import { CONTENT_INSET, PAGE_RADIUS, ShellCommand } from "@bark/protocol"
import type { ExtensionPopup } from "@bark/engine"
import { join } from "node:path"
import { mkdirSync, writeFileSync } from "node:fs"
import { profilePartition, privatePartition } from "./partition.ts"
import { app, session } from "electron"
import { nativeView, nativeWindow } from "./natives.ts"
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

/** Wait for the native event or the renderer that owns the state, including in a hidden window. */
const until = <E>(description: string, ready: Effect.Effect<unknown, E>) =>
	Effect.gen(function* () {
		const deadline = performance.now() + 4000
		while (!(yield* ready)) {
			if (performance.now() > deadline) return yield* Effect.die("Timed out waiting for " + description)
			yield* Effect.sleep(20)
		}
	})

const waitFor = (description: string, ready: () => boolean) => until(description, Effect.sync(ready))

const draggableInset = `getComputedStyle(document.elementFromPoint(innerWidth / 2, ${CONTENT_INSET - 1})).webkitAppRegion === 'drag'`

const verifySidebar = () =>
	Effect.gen(function* () {
		const browser = yield* Browser
		const host = nativeWindow(browser.window)
		const view = (name: string) =>
			browser.window.views().find((v) => v.page.url().includes("view=" + name))
		const settings = view("overlay")?.page
		const tab = browser.activeTabId()
		const page = tab && browser.contentsOf(tab)
		if (!settings || !page) return yield* Effect.die("Missing settings or page")
		const initial = browser.window.contentBounds()
		browser.window.setContentBounds({ ...initial, width: 720, height: 480 })
		const toggle = () => browser.runUserAction("ToggleSidebar", "Ui")
		const origin = process.platform === "darwin" ? host.getWindowButtonPosition() : null
		const close = () => browser.run(ShellCommand.cases.CloseOverlay.make({}))

		toggle()
		browser.run(ShellCommand.cases.SetSidebarSide.make({ side: "Right" }))
		browser.run(ShellCommand.cases.SetSidebarAutoHide.make({ enabled: true }))
		browser.run(ShellCommand.cases.SetSidebarDelay.make({ ms: 0 }))
		toggle()
		browser.runUserAction("ShowSettings", "Ui")
		const controls = `[document.querySelector('[aria-label="Auto-hide sidebar"]'), document.querySelector('[aria-label="Reveal delay"]')]`
		yield* until("pinned settings", settings.run(`${controls}.every(el => el?.disabled)`))
		yield* waitFor("sidebar renderer", () => !!view("sidebar"))
		const panel = view("sidebar")
		if (!panel) return yield* Effect.die("Missing sidebar view")
		const native = nativeView(panel)
		// The smoke window is hidden. Keep Chromium delivering pointer events and animation frames.
		native.webContents.backgroundThrottling = false
		const side = panel.page
		const edge = browser.state().sidebarWidth
		const system = browser.state().windowButtons === "System" && browser.state().addressBar === "Sidebar"
		const bounds = () => native.getBounds()
		const move = (x: number) => native.webContents.sendInputEvent({ type: "mouseMove", x, y: 200 })
		const reveal = (sideName: "Left" | "Right") =>
			Effect.gen(function* () {
				const right = sideName === "Right"
				const x = right ? 3 : edge + PAGE_RADIUS - 3
				const selector = right ? ".sidebar-panel.sidebar-right" : ".sidebar-panel:not(.sidebar-right)"
				yield* until(
					"parked hover strip",
					side.run(`!!document.elementFromPoint(${x}, 200)?.closest('${selector}')`),
				)
				move(x)
				yield* waitFor("sidebar reveal", () => browser.state().sidebarFloating)
				move(edge - 3)
			})
		const verifyFloating = Effect.gen(function* () {
			const { x, y } = bounds()
			const size = browser.window.contentSize()
			const right = browser.state().sidebarSide === "Right"
			yield* until(
				"aligned sidebar and window theme",
				side.run(`{
					const bar = document.querySelector('.sidebar')
					const theme = document.querySelector('.backdrop').getBoundingClientRect()
					const outside = document.elementFromPoint(${right ? PAGE_RADIUS - 1 : edge + 1}, 100)
					outside && !outside.closest('.sidebar-panel') &&
						!bar.inert && bar.getBoundingClientRect().left === ${right ? PAGE_RADIUS : 0} &&
						theme.x === ${-x} && theme.y === ${-y} &&
						theme.width === ${size.width} && theme.height === ${size.height}
				}`),
			)
		})

		yield* until("docked right sidebar", side.run(`!!document.querySelector('.sidebar-edge')`))
		if (bounds().x + edge !== browser.window.contentSize().width)
			return yield* Effect.die("Sidebar did not dock on the right")

		yield* settings.run(`document.querySelector('[aria-label="Show sidebar"]').click(); true`)
		yield* until("editable settings", settings.run(`${controls}.every(el => el?.disabled === false)`))
		close()
		yield* waitFor(
			"right hover strip",
			() => bounds().x === browser.window.contentSize().width - CONTENT_INSET,
		)
		const trackResizes =
			"window.resizes = 0; window.addEventListener('resize',()=>window.resizes++); true"
		yield* page.run(trackResizes)
		yield* side.run(trackResizes)
		yield* reveal("Right")
		yield* verifyFloating
		if (system) {
			if (!origin) return yield* Effect.die("Missing traffic lights")
			const expected = browser.window.contentSize().width - edge + origin.x
			yield* waitFor("native controls", () => host.getWindowButtonPosition()?.x === expected)
			if (host.getWindowButtonPosition()?.y !== origin.y || !(yield* side.run(draggableInset)))
				return yield* Effect.die("Floating sidebar misplaced native controls or title bar")
		}
		yield* side.run(`document.querySelector('[aria-label="New"]').click(); true`)
		yield* waitFor("sidebar menu", () => browser.state().overlay?._tag === "NewMenu")
		const menu = browser.state().overlay
		if (menu?._tag !== "NewMenu" || menu.anchor.x < browser.window.contentSize().width - edge)
			return yield* Effect.die("Menu was not anchored to the right sidebar")
		native.webContents.sendInputEvent({ type: "mouseLeave", x: -2, y: 200 })
		close()
		yield* waitFor(
			"parked after dismissal",
			() => bounds().x === browser.window.contentSize().width - CONTENT_INSET,
		)
		if (system && host.getWindowButtonPosition()?.x !== origin?.x)
			return yield* Effect.die("Hidden window controls left the title bar offscreen")
		if ((yield* page.run("window.resizes")) !== 0 || (yield* side.run("window.resizes")) !== 0)
			return yield* Effect.die("Hover resized the website or sidebar")

		browser.run(ShellCommand.cases.SetSidebarSide.make({ side: "Left" }))
		yield* reveal("Left")
		browser.window.setContentBounds({ ...initial, width: 900, height: 480 })
		yield* verifyFloating
		yield* side.run("window.openSidebar = document.querySelector('.sidebar'); true")
		toggle()
		if (!native.getVisible() || bounds().width !== edge + PAGE_RADIUS)
			return yield* Effect.die("Docking hid the sidebar or dropped its corners before the page moved")
		yield* waitFor("native page edge", () => bounds().width === edge)
		const kept = `window.openSidebar?.isConnected && !window.openSidebar.inert &&
			window.openSidebar.getBoundingClientRect().x === 0 && !document.querySelector('.sidebar-sheet').getAnimations().length`
		if (!(yield* side.run(kept))) return yield* Effect.die("Docking moved or replaced the sidebar")
		toggle()
		yield* until("floating after unpinning", side.run("!document.querySelector('.sidebar-edge')"))
		if (!browser.state().sidebarFloating || !(yield* side.run(kept)))
			return yield* Effect.die("Undocking under the pointer closed the sidebar")
		browser.run(ShellCommand.cases.SetSidebarAutoHide.make({ enabled: false }))
		if (view("sidebar")) return yield* Effect.die("Disabling auto-hide left a panel behind")
		toggle()
		browser.window.setContentBounds(initial)
		console.log("Electron sidebar smoke passed: settings, controls, overlay geometry and docking")
	})

const start = performance.now()
const verify = Effect.gen(function* () {
	const ui = yield* verifyBrowser(start)
	const browser = yield* Browser
	if (browser.state().addressBar !== "Unified" && !(yield* ui.run(draggableInset)))
		return yield* Effect.die("Cannot drag the window above the page")
	yield* verifySidebar()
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
