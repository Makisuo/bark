/**
 * The extensions' preload. In an extension's service worker and its pages it mends what Electron and
 * `electron-chrome-extensions` leave different from Chrome. It runs sandboxed, bundled to one CommonJS file,
 * and imports only `electron` and the channel names. It is registered after the library's preload, so it finds the `chrome.tabs`
 * the library puts in.
 *
 * - `browser` becomes the same object as `chrome`. Chromium gives extensions a `browser` namespace of its
 *   own, but the library adds what Electron lacks (`windows`, `tabs`, `runtime.connectNative`, …) to
 *   `chrome` alone. An extension built with `webextension-polyfill`, as 1Password is, takes the native
 *   `browser` as it finds it, so its background reads `browser.windows.WINDOW_ID_NONE`, throws, and never
 *   starts.
 * - The tab a message comes from says whether it is active, and its window. Electron describes a content
 *   script's tab in `sender.tab` with `active` and `highlighted` always false and `windowId` 0, and nothing
 *   fires `tabs.onHighlighted`.
 *   Dashlane analyses a page's fields only in a tab it was told is active, by one or the other, so it never
 *   offered to fill anything.
 */
import { Channel, isTabActivity, type TabActivity } from "@bark/protocol/channels"
import { contextBridge, ipcRenderer } from "electron"

/**
 * Runs in the extension's world. Electron sends it there as its source, so it refers to nothing outside
 * itself. A getter, so `browser` is whatever `chrome` is; and a setter, since 1Password's pages assign
 * `globalThis.browser` in strict code, where assigning to a getter alone throws and the page stays blank.
 * What an extension assigns is what it reads back from then on.
 */
const aliasBrowser = () => {
	Object.defineProperty(globalThis, "browser", {
		get: () => (globalThis as typeof globalThis & { readonly chrome: object }).chrome,
		set: (value: unknown) => {
			Object.defineProperty(globalThis, "browser", {
				value,
				writable: true,
				configurable: true,
				enumerable: true,
			})
		},
		configurable: true,
		enumerable: true,
	})
}

/**
 * Runs in the extension's world, like `aliasBrowser`, with `activityOf`, which asks the shell about a tab.
 * Each `runtime.onMessage` and `runtime.onConnect` listener finds `sender.tab` saying whether the tab is
 * the active one of its window and which window that is (Electron says window 0): asked once, the first
 * time the listener reads one of them, so a message nobody reads them of costs nothing. It listens to no
 * tab event itself, since each event the library delivers starts the worker it is for. Chrome fires
 * `tabs.onHighlighted` with `tabs.onActivated` when a tab is selected, so a listener of `tabs.onHighlighted`
 * listens to the library's `tabs.onActivated`, given its details as Chrome gives them.
 */
const reportActiveTabs = (activityOf: (tabId: number) => TabActivity) => {
	if (typeof chrome === "undefined" || chrome.tabs?.onActivated === undefined) return
	const { onActivated, onHighlighted } = chrome.tabs

	const mend = (sender: chrome.runtime.MessageSender | undefined) => {
		const tab = sender?.tab
		if (tab?.id === undefined) return
		const { id } = tab
		let asked: TabActivity | undefined
		const activity = () => {
			asked ??= activityOf(id)
			return asked
		}
		for (const key of ["active", "highlighted", "selected"])
			Object.defineProperty(tab, key, {
				get: () => activity().active,
				configurable: true,
				enumerable: true,
			})
		Object.defineProperty(tab, "windowId", {
			get: () => activity().windowId,
			configurable: true,
			enumerable: true,
		})
	}

	/** Has `event` call each listener through what `wrap` makes of it, and know it by the listener. */
	const wrapListeners = <L extends Function>(event: chrome.events.Event<L>, wrap: (listener: L) => L) => {
		const wrapped = new WeakMap<L, L>()
		const add = event.addListener.bind(event)
		const remove = event.removeListener.bind(event)
		const has = event.hasListener.bind(event)
		event.addListener = (listener) => {
			const wrapper = wrapped.get(listener) ?? wrap(listener)
			wrapped.set(listener, wrapper)
			add(wrapper)
		}
		event.removeListener = (listener) => remove(wrapped.get(listener) ?? listener)
		event.hasListener = (listener) => has(wrapped.get(listener) ?? listener)
	}

	wrapListeners(chrome.runtime.onMessage, (listener) => (message, sender, respond) => {
		mend(sender)
		return listener(message, sender, respond)
	})
	wrapListeners(chrome.runtime.onConnect, (listener) => (port) => {
		mend(port.sender)
		listener(port)
	})

	type Highlighted = (highlightInfo: chrome.tabs.TabHighlightInfo) => void
	type Activated = (activeInfo: chrome.tabs.TabActiveInfo) => void
	const forwards = new WeakMap<Highlighted, Activated>()
	onHighlighted.addListener = (listener: Highlighted) => {
		const forward: Activated =
			forwards.get(listener) ?? (({ tabId, windowId }) => listener({ tabIds: [tabId], windowId }))
		forwards.set(listener, forward)
		onActivated.addListener(forward)
	}
	onHighlighted.removeListener = (listener: Highlighted) => {
		const forward = forwards.get(listener)
		if (forward !== undefined) onActivated.removeListener(forward)
		forwards.delete(listener)
	}
	onHighlighted.hasListener = (listener: Highlighted) => forwards.has(listener)
}

if (process.type === "service-worker" || location.href.startsWith("chrome-extension://")) {
	contextBridge.executeInMainWorld({ func: aliasBrowser })
	contextBridge.executeInMainWorld({
		func: reportActiveTabs,
		args: [
			// BOUNDARY: the shell answers with a `TabActivity`; anything else is a tab it does not know.
			(tabId: number): TabActivity => {
				const answer: unknown = ipcRenderer.sendSync(Channel.tabActivity, tabId)
				return isTabActivity(answer)
					? { active: answer.active, windowId: answer.windowId }
					: { active: false, windowId: -1 }
			},
		],
	})
}
