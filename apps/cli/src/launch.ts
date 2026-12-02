/**
 * `bark launch`: starts Bark from this workspace (there is no packaged app yet) and waits until its
 * control socket is up.
 */
import { ControlError } from "@bark/control"
import { discoveryFile } from "@bark/control/paths"
import { Effect, FileSystem, Option } from "effect"
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { discover, withBark } from "./client.ts"

const SHELL_DIR = join(import.meta.dirname, "../../shell")
const STARTUP_TIMEOUT_MS = 30_000

export type WindowMode = "normal" | "background" | "hidden"

const unavailable = (message: string) => new ControlError({ reason: "NotAvailable", message })

/** Whether a Bark already answers in `profile`. */
const running = (profile: string) =>
	withBark(profile, (client) => client.state({})).pipe(
		Effect.as(true),
		Effect.catch(() => Effect.succeed(false)),
	)

export const launch = (profile: Option.Option<string>, resolved: string, windowMode: WindowMode) =>
	Effect.gen(function* () {
		if (yield* running(resolved)) return `Bark is already running in ${resolved}`
		if (!existsSync(join(SHELL_DIR, "dist/main.js")))
			return yield* unavailable(
				`Bark is not built: run \`bun run build\` in ${SHELL_DIR} and \`bunx vite build\` in apps/ui first`,
			)
		const electron = yield* Effect.try({
			// BOUNDARY: `electron`'s main export is the path to its binary.
			try: () => String(createRequire(join(SHELL_DIR, "package.json"))("electron")),
			catch: () => unavailable("Electron is not installed in apps/shell: run `bun install`"),
		})
		const fs = yield* FileSystem.FileSystem
		yield* fs.remove(discoveryFile(resolved), { force: true }).pipe(Effect.ignore)
		const env: NodeJS.ProcessEnv = {
			...process.env,
			BARK_WINDOW: windowMode === "normal" ? "" : windowMode,
		}
		if (Option.isSome(profile)) env.BARK_PROFILE_DIR = profile.value
		// Node's own spawn, not Effect's: Bark must outlive this command, and a scoped Effect child
		// process is killed when its scope closes.
		const child = spawn(electron, [SHELL_DIR], {
			detached: true,
			stdio: "ignore",
			env,
		})
		child.unref()
		const started = Date.now()
		while (Date.now() - started < STARTUP_TIMEOUT_MS) {
			if (
				yield* discover(resolved).pipe(
					Effect.as(true),
					Effect.catch(() => Effect.succeed(false)),
				)
			)
				if (yield* running(resolved))
					return `Bark is running in ${resolved} (pid ${child.pid ?? "?"})`
			yield* Effect.sleep(250)
		}
		return yield* unavailable(`Bark did not open its control socket within ${STARTUP_TIMEOUT_MS / 1000}s`)
	})
