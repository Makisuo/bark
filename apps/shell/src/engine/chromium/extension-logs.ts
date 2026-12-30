/**
 * What a profile's extensions log in their own pages and content scripts, kept from the moment the profile
 * starts: what one logs as it starts is otherwise gone before anyone opens its developer tools. A service
 * worker's console is not among it: Chromium gives that only to developer tools attached to the worker, which
 * would keep it from ever stopping.
 */
import type { ExtensionLog } from "@bark/engine"

/** The most kept for each extension: the oldest go first. A password manager logs a thousand as it starts. */
export const LOGS_KEPT = 2_000
/** A longer message is cut to this many characters. */
export const MESSAGE_CHARS = 4_000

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
export type ExtensionLogs = ReturnType<typeof makeExtensionLogs>
