/**
 * The browser UI's preload. It runs sandboxed, so it is bundled to one CommonJS file: it exposes the
 * shell's channels as `window.bark` and defines `<browser-action-list>`, the extensions' toolbar
 * buttons, which the UI places like any other element.
 *
 * BOUNDARY: IPC payloads cross here unparsed; the UI decodes them with `@bark/protocol` (`ShellBridge`).
 */
import { Channel } from "@bark/protocol/channels"
import { contextBridge, ipcRenderer } from "electron"
import { injectBrowserAction } from "electron-chrome-extensions/browser-action"

if (process.isMainFrame) injectBrowserAction()

const listen = (channel: string, listener: (payload: unknown) => void) => {
	const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => listener(payload)
	ipcRenderer.on(channel, handler)
	return () => {
		ipcRenderer.off(channel, handler)
	}
}

if (process.isMainFrame)
	contextBridge.exposeInMainWorld("bark", {
		ready: () => ipcRenderer.send(Channel.ready),
		send: (command: unknown) => ipcRenderer.send(Channel.command, command),
		onState: (listener: (state: unknown) => void) => listen(Channel.state, listener),
		onHistory: (listener: (history: unknown) => void) => listen(Channel.history, listener),
	})
