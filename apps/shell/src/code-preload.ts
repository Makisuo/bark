/**
 * The preload of the hidden page that runs an agent's code (`control/code.ts`). It runs sandboxed and is
 * bundled to one CommonJS file. All it gives the page is `window.__bark.call`, which asks the shell to
 * run one control request for this run and resolves with the answer.
 *
 * BOUNDARY: the tag and payload cross here unparsed; the shell decodes them with the request's schema.
 */
import { Channel } from "@bark/protocol/channels"
import { contextBridge, ipcRenderer } from "electron"

contextBridge.exposeInMainWorld("__bark", {
	call: (tag: string, payload: unknown): Promise<unknown> =>
		ipcRenderer.invoke(Channel.codeCall, tag, payload),
})
