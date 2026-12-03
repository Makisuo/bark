/**
 * The extensions' preload: in an extension's service worker and its pages, `browser` becomes the same
 * object as `chrome`, as it is in Chrome. It runs sandboxed, bundled to one CommonJS file, and imports only
 * `electron`.
 *
 * Chromium gives extensions a `browser` namespace of its own, but `electron-chrome-extensions` adds what
 * Electron lacks (`windows`, `tabs`, `runtime.connectNative`, …) to `chrome` alone. An extension built
 * with `webextension-polyfill`, as 1Password is, takes the native `browser` as it finds it, so its
 * background reads `browser.windows.WINDOW_ID_NONE`, throws, and never starts.
 */
import { contextBridge } from "electron"

/**
 * Runs in the extension's world. Electron sends it there as its source, so it refers to nothing outside
 * itself. A getter, so `browser` is whatever `chrome` is, whichever preload runs first; and a setter,
 * since 1Password's pages assign `globalThis.browser` in strict code, where assigning to a getter alone
 * throws and the page stays blank. What an extension assigns is what it reads back from then on.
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

if (process.type === "service-worker" || location.href.startsWith("chrome-extension://")) {
	contextBridge.executeInMainWorld({ func: aliasBrowser })
}
