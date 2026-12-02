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
import { basename, join } from "node:path"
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

/** How to start Bark: a program and its arguments. */
interface Starter {
	readonly program: string
	readonly args: ReadonlyArray<string>
}

/** Bark in an app bundle: its executable is the one in `Contents/MacOS`, named after the app. */
const fromApp = (app: string): Starter | null => {
	const name = basename(app, ".app")
	const program = join(app, "Contents", "MacOS", name)
	return existsSync(program) ? { program, args: [] } : null
}

/** Bark built in this workspace, run with the workspace's Electron. */
const fromWorkspace = (): Starter | null => {
	if (!existsSync(join(SHELL_DIR, "dist/main.js"))) return null
	try {
		// BOUNDARY: `electron`'s main export is the path to its binary.
		const program = String(createRequire(join(SHELL_DIR, "package.json"))("electron"))
		return { program, args: [SHELL_DIR] }
	} catch {
		return null
	}
}

/**
 * Where Bark is: the app `--app` or `BARK_APP` names, else this workspace's build, else the app in
 * /Applications.
 */
const findBark = (app: Option.Option<string>): Starter | null => {
	const named = Option.getOrUndefined(app) ?? process.env.BARK_APP
	if (named !== undefined) return fromApp(named)
	return fromWorkspace() ?? fromApp("/Applications/Bark.app")
}

export const launch = (
	profile: Option.Option<string>,
	resolved: string,
	windowMode: WindowMode,
	app: Option.Option<string>,
) =>
	Effect.gen(function* () {
		if (yield* running(resolved)) return `Bark is already running in ${resolved}`
		const starter = findBark(app)
		if (starter === null)
			return yield* unavailable(
				"Bark was not found: pass --app /path/to/Bark.app, or build this workspace (`bun run build` in apps/shell, `bunx vite build` in apps/ui)",
			)
		const fs = yield* FileSystem.FileSystem
		yield* fs.remove(discoveryFile(resolved), { force: true }).pipe(Effect.ignore)
		const env: NodeJS.ProcessEnv = {
			...process.env,
			BARK_WINDOW: windowMode === "normal" ? "" : windowMode,
		}
		if (Option.isSome(profile)) env.BARK_PROFILE_DIR = profile.value
		// Node's own spawn, not Effect's: Bark must outlive this command, and a scoped Effect child
		// process is killed when its scope closes.
		const child = spawn(starter.program, [...starter.args], {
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
