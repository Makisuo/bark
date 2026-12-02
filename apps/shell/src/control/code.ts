/**
 * Code mode (`run_code`): an agent sends a script instead of many tool calls, and the script drives Bark
 * through `bark.<request>(payload)`, the same requests the CLI and MCP tools make. Opening twenty tabs,
 * grouping them and picturing each is one call.
 *
 * The script runs in Bark, in a hidden page of its own: a sandboxed Chromium renderer with no Node, in an
 * in-memory session whose own network requests are refused, so the code can reach nothing but the
 * `bark` object. Each `bark` call goes through the preload (`code-preload.ts`) to `call`, which runs it as
 * any agent's request is run, asking the user first where one would.
 */
import { ControlError } from "@bark/control"
import { Effect } from "effect"
import { BrowserWindow, ipcMain, session } from "electron"
import { randomUUID } from "node:crypto"
import { join } from "node:path"

const PRELOAD = join(import.meta.dirname, "code-preload.cjs")
const CALL = "bark:code-call"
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
	readonly call: (tag: string, payload: unknown) => Promise<CallAnswer>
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

/** The in-memory session runs use: the page itself is about:blank, and anything it fetches is refused. */
let runnerSession: Electron.Session | undefined
const sessionForRuns = () => {
	if (runnerSession !== undefined) return runnerSession
	const created = session.fromPartition(`bark-code-${randomUUID()}`, { cache: false })
	created.webRequest.onBeforeRequest((details, callback) =>
		callback({ cancel: !details.url.startsWith("about:") && !details.url.startsWith("devtools:") }),
	)
	created.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
	runnerSession = created
	return created
}

/** The runs going on, by their page's WebContents id; scripts can run side by side. */
const runs = new Map<number, CodeRun>()
let answering = false

/** One handler for every run: a call is answered for the run whose page made it, and no other page. */
const answerCalls = () => {
	if (answering) return
	answering = true
	ipcMain.handle(CALL, (event, tag: unknown, payload: unknown) => {
		const run = runs.get(event.sender.id)
		if (run === undefined) throw new Error("Not a code run's page")
		return typeof tag === "string" && run.tags.includes(tag)
			? run.call(tag, payload)
			: Promise.resolve<CallAnswer>({
					ok: false,
					reason: "Invalid",
					message: `bark has no ${String(tag)}`,
				})
	})
}

export const runCode = (run: CodeRun) =>
	Effect.acquireUseRelease(
		Effect.sync(() => {
			const window = new BrowserWindow({
				show: false,
				webPreferences: {
					session: sessionForRuns(),
					preload: PRELOAD,
					sandbox: true,
					contextIsolation: true,
					nodeIntegration: false,
					backgroundThrottling: false,
				},
			})
			const contents = window.webContents
			const logs: Array<string> = []
			let logged = 0
			contents.on("console-message", ({ level, message }) => {
				if (logged > MAX_LOG_CHARS) return
				// Electron's advice to its developers, not the script's output.
				if (message.startsWith("Electron Security Warning")) return
				const line = level === "info" || level === "debug" ? message : `${level}: ${message}`
				logged += line.length
				logs.push(logged > MAX_LOG_CHARS ? `${line.slice(0, 200)} … (more output was dropped)` : line)
			})
			answerCalls()
			runs.set(contents.id, run)
			return { window, contents, logs }
		}),
		({ contents, logs }) =>
			Effect.gen(function* () {
				const started = Date.now()
				yield* Effect.promise(() => contents.loadURL("about:blank"))
				const value = yield* Effect.tryPromise({
					try: (): Promise<unknown> => contents.executeJavaScript(wrap(run.code, run.tags), true),
					catch: (error) =>
						new ControlError({
							reason: "PageError",
							message: `The script threw: ${messageOf(error)}`,
						}),
				}).pipe(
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
		({ window, contents }) =>
			Effect.sync(() => {
				runs.delete(contents.id)
				window.destroy()
			}),
	)

/** An error's message as the page threw it: Electron prefixes its own words, which say nothing new. */
const messageOf = (error: unknown) =>
	(error instanceof Error ? error.message : String(error)).replace(
		/^Error invoking remote method[^:]*: /,
		"",
	)
