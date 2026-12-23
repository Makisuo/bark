import { RunePlatform } from "./Platform.ts"
/**
 * One run's native process (`bark-rune`) and its line: a page line for each engine the platform has on it
 * (`pages`), what the shell writes to it, what it asks of it, and what it says that is the shell's, decoded
 * (`Lines.ts`). The process is the run's: it goes as the run's scope closes.
 */
import { join } from "node:path"
import { Context, Effect, Exit, Layer, Option, type Scope } from "effect"
import type { ProcessExit } from "../engine/process.ts"
import type { ChromeTransportDefinition, Event, RequestFailed } from "../engine/portable/transport.ts"
import { nativeProcess } from "../engine/portable/process.ts"
import type { EngineLine, NativeEngine } from "../engine/portable/native.ts"
import { linkFromOtherApp } from "../links.ts"
import { parseLine, type RuneLine } from "@bark/ui/rune/Lines"
import { CrashReports } from "./Supervisor.ts"
import { RuneHandoff } from "./Handoff.ts"
import { ProfileLock } from "./profile.ts"

export interface NativeBridgeDefinition {
	/**
	 * An engine's pages, on a channel of the native process's line that its tag names, with the fields it
	 * takes from the browser's folder (`root`) on everything sent to them (`nativeLine`).
	 */
	readonly pages: (engine: NativeEngine, root: string) => EngineLine
	/** Ends the native process. */
	readonly quit: () => void
	/** Sends the native process a line. */
	readonly write: (line: string) => void
	/** BOUNDARY: sends a request, and waits for the native side's answer, which whoever asked decodes. */
	readonly ask: (request: Readonly<Record<string, unknown>>) => Effect.Effect<unknown, RequestFailed>
	/** An event, as if the native process had said it (a UI view's `Ready`, its `Message`). */
	readonly listen: ChromeTransportDefinition["listen"]
	readonly dispatch: (event: Event) => void
	/** How the native process went, once it has. */
	readonly exit: Effect.Effect<ProcessExit>
	/** Hands `listener` each of the shell's lines until the scope closes. */
	readonly hear: (listener: (line: RuneLine) => void) => Effect.Effect<void, never, Scope.Scope>
}

export class NativeBridge extends Context.Service<NativeBridge, NativeBridgeDefinition>()(
	"bark/rune/NativeBridge",
) {
	/** The native process and incoming links belong to the same application. */
	static readonly layer = Layer.effect(
		NativeBridge,
		Effect.gen(function* () {
			const { binary, incoming, nativeEnvironment } = yield* RunePlatform
			const reports = yield* CrashReports
			const handoff = (yield* RuneHandoff).take()
			const { directory } = yield* ProfileLock
			let listener: ((line: RuneLine) => void) | undefined
			let buffered: Array<RuneLine> | undefined = []
			const { pages, quit, exit, write, chromeEvents, ask } = yield* nativeProcess(
				binary,
				"rune",
				(line) => {
					const opened = linkFromOtherApp(line)
					if (
						opened !== undefined ||
						line.startsWith("open-url ") ||
						line.startsWith("open-file ")
					) {
						if (opened !== undefined) incoming.deliver(opened)
						return true
					}
					return Option.match(parseLine(line), {
						onNone: () => false,
						onSome: Exit.match({
							onSuccess: (said) => {
								if (listener !== undefined) listener(said)
								else buffered?.push(said)
								return true
							},
							onFailure: (cause) => {
								reports.log("Unreadable line from Bark's native process: " + line, cause)
								return true
							},
						}),
					})
				},
				{
					BARK_RUNE_NATIVE: "1",
					// Where the Windows host keeps its window's place (`place.rs`): it opens there before the shell
					// can say anything to it.
					BARK_WINDOW_FILE: join(directory, "window.json"),
					...(handoff !== undefined && { BARK_HANDOFF: handoff }),
					...nativeEnvironment,
				},
			)
			return NativeBridge.of({
				pages,
				quit,
				write,
				ask,
				...chromeEvents,
				exit,
				hear: (next) =>
					Effect.acquireRelease(
						Effect.sync(() => {
							listener = next
							const pending = buffered
							buffered = undefined
							if (pending !== undefined) for (const line of pending) next(line)
						}),
						() =>
							Effect.sync(() => {
								if (listener === next) listener = undefined
							}),
					),
			})
		}),
	)
}
