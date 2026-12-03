/**
 * The scripts the benchmarks put into Bark. They are strings, run with `Runtime.evaluate` (and, for
 * pages, on each new document), so each is written to run more than once without doubling up.
 *
 * Times that cross processes are taken by the bench itself, when a probe calls a binding
 * (`Runtime.addBinding`): every latency is then on one clock, the bench's, and includes the hop over
 * the DevTools socket (well under a millisecond on the same machine).
 */

/** The binding the UI's probe calls with a token once what it waited for is on a frame. */
export const UI_BINDING = "benchPainted"
/** The binding a page's probe calls when it is shown or first paints. */
export const PAGE_BINDING = "benchShown"

/**
 * In the UI's view: records the time of every frame while recording (`requestAnimationFrame`, which runs
 * once per display refresh unless the UI's main thread misses it), keeps the latest `BrowserState` the
 * shell sent, and calls `benchPainted(token)` at the first frame on which an element matching a selector
 * is in the document.
 */
export const UI_PROBE = `(() => {
	if (window.__bench) return true
	const frames = []
	let recording = false
	const tick = (time) => {
		if (recording) frames.push(time)
		requestAnimationFrame(tick)
	}
	requestAnimationFrame(tick)
	const bench = {
		state: null,
		start() {
			frames.length = 0
			states = 0
			recording = true
		},
		/**
		 * The frames, how many states the shell sent meanwhile, and how big the last one is as JSON: what
		 * each change costs the shell to encode and send and the UI to decode. Measured once, at the end,
		 * so the measuring costs no frame.
		 */
		stop() {
			recording = false
			return { frames: frames.slice(), states, bytes: JSON.stringify(bench.state ?? null).length }
		},
		when(selector, token, timeout) {
			const done = () => requestAnimationFrame(() => globalThis.${UI_BINDING}(token))
			if (document.querySelector(selector) !== null) return done()
			const observer = new MutationObserver(() => {
				if (document.querySelector(selector) === null) return
				observer.disconnect()
				done()
			})
			observer.observe(document.body, { subtree: true, childList: true, attributes: true })
			// A step that never shows stops being looked for, so it costs later frames nothing.
			setTimeout(() => observer.disconnect(), timeout)
		},
		/** Whether every one of the URLs is open in a tab that has loaded. */
		loaded(urls) {
			const tabs = bench.state?.tabs ?? []
			return urls.every((url) => tabs.some((tab) => tab.url === url && !tab.loading))
		},
		center(selector) {
			const element = document.querySelector(selector)
			if (element === null) return null
			element.scrollIntoView({ block: "nearest" })
			const rect = element.getBoundingClientRect()
			return [Math.round(rect.x + rect.width / 2), Math.round(rect.y + rect.height / 2)]
		},
		refresh() {
			return new Promise((resolve) => {
				const times = []
				const tick = (time) => {
					times.push(time)
					if (times.length < 121) requestAnimationFrame(tick)
					else resolve(times)
				}
				requestAnimationFrame(tick)
				// A window that is hidden or covered draws nothing; what came by then tells.
				setTimeout(() => resolve(times), 3000)
			})
		},
	}
	let states = 0
	window.bark.onState((state) => {
		bench.state = state
		if (recording) states++
	})
	// The shell sends the state as it changes; asked, it sends it now, for a probe that came in after.
	window.bark.ready()
	window.__bench = bench
	return true
})()`

/**
 * In a tab's page, on every new document: calls `benchShown` when the page learns it is on screen
 * (`visible`), at its next frame after that (`shown`), and at its first contentful paint (`paint`), with
 * which it was and the page's URL.
 */
export const PAGE_PROBE = `(() => {
	if (window.__benchProbe) return
	window.__benchProbe = true
	const send = (kind) => globalThis.${PAGE_BINDING}?.(JSON.stringify({ kind, url: location.href }))
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState !== "visible") return
		send("visible")
		requestAnimationFrame(() => send("shown"))
	})
	try {
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) if (entry.name === "first-contentful-paint") send("paint")
		}).observe({ type: "paint" })
	} catch {}
})()`

/**
 * In Electron's main process, over Node's inspector: a timer every 2 ms, which notes how late it ran while
 * recording. A late timer is the main thread being busy, with JavaScript or with Chromium's own work, and
 * while it is busy the shell answers nothing: no input, no view switched, no state sent.
 */
export const MAIN_PROBE = `(() => {
	if (globalThis.__bench) return true
	// Electron's module, from Node's inspector: the main process is an ES module, so there is no require.
	const { app, BrowserWindow, webContents } = process.getBuiltinModule("node:module").createRequire(process.cwd() + "/")("electron")
	const INTERVAL = 2
	const stalls = []
	let recording = false
	let last = performance.now()
	setInterval(() => {
		const now = performance.now()
		const late = now - last - INTERVAL
		last = now
		if (recording && late > 1) stalls.push(late)
	}, INTERVAL)
	globalThis.__bench = {
		start() {
			stalls.length = 0
			last = performance.now()
			recording = true
		},
		stop() {
			recording = false
			return stalls.slice()
		},
		/** The renderer process of the UI's view: the one whose page is the UI without a query. */
		uiPid() {
			const ui = webContents.getAllWebContents().find((each) => each.getURL().endsWith("/index.html"))
			return ui === undefined ? -1 : ui.getOSProcessId()
		},
		/**
		 * Brings the window forward and keeps it over other apps' windows: a window macOS sees as covered
		 * draws no frames, and an app started from a terminal does not come forward by itself.
		 */
		front() {
			app.focus({ steal: true })
			for (const window of BrowserWindow.getAllWindows()) {
				if (!window.isVisible()) continue
				window.setAlwaysOnTop(true, "floating")
				window.moveTop()
				window.focus()
			}
			return true
		},
	}
	return true
})()`
