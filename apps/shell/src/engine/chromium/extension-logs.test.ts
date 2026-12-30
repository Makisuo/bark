import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import type { ExtensionsContext } from "../portable/platform.ts"
import { chromium } from "./engine.ts"
import { LOGS_KEPT, makeExtensionLogs, MESSAGE_CHARS } from "./extension-logs.ts"

const DARK_READER = "eimadpbcbfnmbkopoojfekhnkhdbieeh"
const entry = (message: string) => ({
	level: "info" as const,
	context: "page" as const,
	source: `chrome-extension://${DARK_READER}/popup.js`,
	line: 3,
	message,
})

/** What a profile's extensions logged, as the line from `bark-chromium` brings it. */
const profile = () => {
	const { hooks, extra } = chromium.connect?.(() => {}) ?? {}
	// SAFETY: the logs need the profile's name and folder; nothing else of the context is read until an
	// extension is loaded or clicked, which this test does not do.
	const context = {
		options: { profile: "work", profilePath: "/nowhere", extensionsPath: undefined },
		handlers: {},
		root: "/nowhere",
		request: () => Effect.succeed([]),
		runFork: () => {},
	} as unknown as ExtensionsContext
	const runtime = hooks?.extensionRuntime?.(context)
	const say = (fields: Record<string, unknown>) =>
		extra?.(
			JSON.stringify({
				_tag: "ExtensionLog",
				id: 0,
				profile: "work",
				extension: DARK_READER,
				...entry("ready"),
				...fields,
			}),
		)
	return { logs: (since: number) => runtime?.logs?.(DARK_READER, since) ?? [], say }
}

describe("an extension's logs", () => {
	it("are kept for the profile it runs in, and read from where a reader stopped", () => {
		const { logs, say } = profile()
		expect(say({})).toBe(true)
		say({ message: "failed", level: "error", context: "content-script" })
		say({ message: "another profile's", profile: "home" })
		say({ message: "another extension's", extension: "a".repeat(32) })
		expect(logs(0).map(({ seq, message }) => [seq, message])).toEqual([
			[1, "ready"],
			[2, "failed"],
		])
		expect(logs(1)).toMatchObject([
			{ message: "failed", level: "error", context: "content-script", line: 3 },
		])
	})

	it("keep the newest, and cut a long message", () => {
		const logs = makeExtensionLogs(() => 42)
		for (let index = 0; index <= LOGS_KEPT; index += 1) logs.add(DARK_READER, entry(String(index)))
		const kept = logs.since(DARK_READER, 0)
		expect(kept).toHaveLength(LOGS_KEPT)
		expect(kept[0]).toMatchObject({ message: "1", time: 42 })
		logs.add(DARK_READER, entry("x".repeat(MESSAGE_CHARS + 10)))
		expect(logs.since(DARK_READER, LOGS_KEPT + 1)[0]?.message).toHaveLength(MESSAGE_CHARS + 1)
	})
})
