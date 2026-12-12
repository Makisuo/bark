/**
 * The preload of extensions' pages and service workers that gives an extension with the `sidePanel`
 * permission `chrome.sidePanel`, which Electron and `electron-chrome-extensions` lack, answered by the shell
 * (`Channel.sidePanel`, `engine/electron/side-panels.ts`). Without it, an extension that opens its panel from
 * its toolbar button (`setPanelBehavior({ openPanelOnActionClick: true })`) threw as it started, and its
 * button did nothing.
 *
 * It runs before the library's preload, which freezes `chrome` once it has put its own APIs in; the library
 * leaves alone an API it does not define. Like `extension-preload.ts`, it runs sandboxed: it imports only
 * `electron` and the protocol's channels.
 */
import { Channel, SIDE_PANEL_METHODS } from "@bark/protocol/channels"
import { contextBridge, ipcRenderer } from "electron"

/**
 * Runs in the extension's world (Electron sends it there as its source, so it refers to nothing outside
 * itself), with `call`, which sends a `chrome.sidePanel` call to the shell. Each of `methods` returns a
 * promise, or calls back a trailing callback, as Chrome's do. Only an extension with the `sidePanel`
 * permission gets it, as in Chrome.
 */
const addSidePanel = (
	methods: ReadonlyArray<string>,
	call: (method: string, argument: unknown) => Promise<unknown>,
) => {
	if (typeof chrome === "undefined" || chrome.runtime?.getManifest === undefined) return
	if ("sidePanel" in chrome && chrome.sidePanel !== undefined) return
	if (!(chrome.runtime.getManifest().permissions ?? []).includes("sidePanel")) return
	const api: Record<string, (...args: ReadonlyArray<unknown>) => Promise<unknown> | undefined> = {}
	for (const method of methods)
		api[method] = (...args) => {
			const last = args.at(-1)
			if (typeof last !== "function") return call(method, args[0])
			call(method, args.length > 1 ? args[0] : undefined).then(
				(result) => last(result),
				(error: unknown) => console.error(`chrome.sidePanel.${method}:`, error),
			)
			return undefined
		}
	Object.defineProperty(chrome, "sidePanel", { value: api, configurable: true, enumerable: true })
}

if (process.type === "service-worker" || location.href.startsWith("chrome-extension://"))
	contextBridge.executeInMainWorld({
		func: addSidePanel,
		args: [
			SIDE_PANEL_METHODS,
			// BOUNDARY: what the shell answers is the extension's to read, as Chrome's answer would be.
			(method: string, argument: unknown): Promise<unknown> =>
				ipcRenderer.invoke(Channel.sidePanel, method, argument),
		],
	})
