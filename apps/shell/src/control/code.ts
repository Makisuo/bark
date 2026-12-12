import { fail } from "./errors.ts"
/**
 * Code mode (`run_code`): an agent sends a script instead of many tool calls, and the script drives Bark
 * through `bark.<request>(payload)`, the same requests the CLI and MCP tools make. Opening twenty tabs,
 * grouping them and picturing each is one call.
 *
 * The script runs in Bark, in a hidden page of its own: a sandboxed Chromium renderer with no Node, in an
 * in-memory session whose own network requests are refused, so the code can reach nothing but the
 * `bark` object. Each `bark` call goes through the preload (`code-preload.ts`) to `call`, which runs it as
 * any agent's request is run, asking the user first where one would. The calls belong to the run: when it
 * ends, times out or its agent goes, a call still going is interrupted, and its question to the user
 * closes with it.
 */
import { ControlError } from "@bark/control"
import { Effect, FiberSet } from "effect"
import { Engine } from "@bark/engine"

/** The most console output a run keeps, so a chatty loop does not flood the agent. */
const MAX_LOG_CHARS = 20_000

/** What a run's `bark` call is answered with: the request's result, or why it failed. */
export type CallAnswer =
	| { readonly ok: true; readonly value: unknown }
	| { readonly ok: false; readonly reason: string; readonly message: string }

export interface CodeRun {
	readonly code: string
	readonly timeoutMs: number
	/** The requests the script may make, by tag: every one in `ControlRpcs` but `watch` and `run_code`. */
	readonly tags: ReadonlyArray<string>
	/** BOUNDARY: runs one request for the script; `payload` is whatever the script passed. */
	readonly call: (tag: string, payload: unknown) => Effect.Effect<CallAnswer>
}

interface CodeResult {
	/** What the script returned. */
	readonly value: unknown
	readonly logs: ReadonlyArray<string>
	readonly ms: number
}

/**
 * The script's surroundings: `bark` with one async function per request and `sleep`, and the script in
 * an async function so it can `await` and `return`. A failed request throws an `Error` whose message
 * starts with its reason (`StaleRef: …`), so the script can catch it.
 */
const wrap = (code: string, tags: ReadonlyArray<string>) => `(async () => {
	const call = window.__bark.call
	const bark = Object.freeze(Object.fromEntries(${JSON.stringify(tags)}.map((tag) => [tag, async (payload = {}) => {
		const answer = await call(tag, payload)
		if (answer.ok) return answer.value
		const error = new Error(answer.reason + ": " + answer.message)
		error.reason = answer.reason
		throw error
	}])))
	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
	return await (async () => {
${code}
	})()
})()`

export const runCode = (run: CodeRun) =>
	Effect.scoped(
		Effect.gen(function* () {
			const engine = (yield* Engine).automation
			if (!engine) return yield* fail("NotAvailable", "This engine does not support automation")
			const logs: Array<string> = []
			let logged = 0
			// Made before the host, so it closes after it: no call starts once the page is gone, and the
			// calls still going are interrupted.
			const runCall = yield* FiberSet.makeRuntimePromise<never, CallAnswer, never>()
			const host = yield* engine.createScriptHost(
				// A call for a request the script may not make is answered as one bark does not have.
				(tag, payload) =>
					runCall(
						run.tags.includes(tag)
							? run.call(tag, payload)
							: Effect.succeed<CallAnswer>({
									ok: false,
									reason: "Invalid",
									message: `bark has no ${tag}`,
								}),
					),
				// Kept as it is logged, so the lines a script logs as it ends are not lost.
				({ level, message }) => {
					if (logged > MAX_LOG_CHARS) return
					// Electron's advice to its developers, not the script's output.
					if (message.startsWith("Electron Security Warning")) return
					const line = level === "info" || level === "debug" ? message : `${level}: ${message}`
					logged += line.length
					logs.push(
						logged > MAX_LOG_CHARS ? `${line.slice(0, 200)} … (more output was dropped)` : line,
					)
				},
			)
			const started = Date.now()
			yield* host.page.loadAndWait("about:blank")
			const value = yield* host.page.run(wrap(run.code, run.tags), true).pipe(
				Effect.mapError(
					({ cause }) =>
						new ControlError({
							reason: "PageError",
							message: `The script threw: ${messageOf(cause)}`,
						}),
				),
				Effect.timeoutOrElse({
					duration: run.timeoutMs,
					orElse: () =>
						Effect.fail(
							new ControlError({
								reason: "Timeout",
								message: `The script did not finish in ${run.timeoutMs / 1000}s`,
							}),
						),
				}),
			)
			return { value, logs, ms: Date.now() - started } satisfies CodeResult
		}),
	)

/** An error's message as the page threw it: Electron prefixes its own words, which say nothing new. */
const messageOf = (error: unknown) =>
	(error instanceof Error ? error.message : String(error)).replace(
		/^Error invoking remote method[^:]*: /,
		"",
	)
