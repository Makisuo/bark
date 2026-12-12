/**
 * What a session's extensions log, kept from the moment the session starts: a service worker's console
 * is otherwise seen only in its DevTools, and what it logs as it starts is gone before anyone opens them.
 */
import type { ExtensionLog } from "@bark/engine"

/** The most kept for each extension: the oldest go first. A password manager logs a thousand as it starts. */
export const LOGS_KEPT = 2_000
/** A longer message is cut to this many characters. */
export const MESSAGE_CHARS = 4_000

/** The extension a `chrome-extension://` URL belongs to, or none for any other URL. */
export const extensionOfUrl = (url: string): string | undefined =>
	/^chrome-extension:\/\/([a-p]{32})\//.exec(url)?.[1]

/** A service worker's console levels, verbose to error, as Electron numbers them. */
const WORKER_LEVELS: ReadonlyArray<ExtensionLog["level"]> = ["debug", "info", "warning", "error"]

export const workerLevel = (level: number): ExtensionLog["level"] => WORKER_LEVELS[level] ?? "info"

export const makeExtensionLogs = (now: () => number = Date.now) => {
	const logs = new Map<string, Array<ExtensionLog>>()
	let seq = 0
	return {
		add: (id: string, entry: Omit<ExtensionLog, "seq" | "time">) => {
			const kept = logs.get(id) ?? []
			logs.set(id, kept)
			seq += 1
			const message =
				entry.message.length > MESSAGE_CHARS
					? `${entry.message.slice(0, MESSAGE_CHARS)}…`
					: entry.message
			kept.push({ ...entry, message, seq, time: now() })
			if (kept.length > LOGS_KEPT) kept.splice(0, kept.length - LOGS_KEPT)
		},
		since: (id: string, after: number): ReadonlyArray<ExtensionLog> =>
			(logs.get(id) ?? []).filter((entry) => entry.seq > after),
	}
}
