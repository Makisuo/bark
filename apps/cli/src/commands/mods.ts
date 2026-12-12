import { ControlError } from "@bark/control"
import { modProblem, parseMod } from "@bark/protocol"
import { Console, Effect, FileSystem, Result, Stream } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { basename, dirname, resolve } from "node:path"
import { optional, print, printOk, run } from "./shared.ts"

/** Checks a manifest's text and asks Bark to install it. */
const saveMod = (text: string, enabled: boolean | undefined) =>
	Effect.gen(function* () {
		const result = parseMod(text)
		if (Result.isFailure(result))
			return yield* new ControlError({ reason: "Invalid", message: result.failure.message })
		const manifest = result.success
		const problem = modProblem(manifest)
		if (problem) return yield* new ControlError({ reason: "Invalid", message: problem })
		const mod = yield* run((client) => client("mod_save", { manifest, enabled }))
		yield* print(mod, () => `Saved ${manifest.name} (${mod.enabled ? "on" : "off"})`)
	})

/**
 * Installs the file now and again each time it is written, until interrupted. The directory is
 * watched, not the file, so an editor that saves by replacing the file is still followed. A bad save
 * or a refusal is reported and the next write tries again.
 */
const watchMod = (file: string, enabled: boolean | undefined) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const path = resolve(file)
		const name = basename(path)
		const once = fs.readFileString(path).pipe(
			Effect.flatMap((text) => saveMod(text, enabled)),
			Effect.catch((error) =>
				Console.error(error instanceof ControlError ? error.message : String(error)),
			),
		)
		yield* once
		yield* Console.error(`Watching ${file}. Press Ctrl+C to stop.`)
		yield* fs.watch(dirname(path)).pipe(
			Stream.filter((event) => basename(event.path) === name && event._tag !== "Remove"),
			Stream.debounce("150 millis"),
			Stream.runForEach(() => once),
		)
	})

export const modCommands = {
	mod_list: Command.make("mods", {}, () =>
		run((client) => client("mod_list", {})).pipe(
			Effect.flatMap((mods) =>
				print(
					mods,
					() =>
						mods
							.map(
								({ enabled, manifest }) =>
									`${enabled ? " " : "-"} ${manifest.id} · ${manifest.name}`,
							)
							.join("\n") || "No Bark mods",
				),
			),
		),
	).pipe(Command.withDescription("List Bark mods in this profile (--json for full manifests)")),
	mod_save: Command.make(
		"mod",
		{
			file: Argument.String("file").pipe(
				Argument.withDescription("Manifest JSON file, or - for stdin"),
			),
			state: Flag.Literals("state", ["on", "off"]).pipe(Flag.optional),
			watch: Flag.Boolean("watch").pipe(
				Flag.withAlias("w"),
				Flag.withDescription("Install again each time the file changes, until interrupted"),
				Flag.withDefault(false),
			),
		},
		({ file, state, watch }) =>
			Effect.gen(function* () {
				const setting = optional(state)
				const enabled = setting === undefined ? undefined : setting === "on"
				if (watch) {
					if (file === "-")
						return yield* new ControlError({
							reason: "Invalid",
							message: "--watch needs a file, not stdin",
						})
					return yield* watchMod(file, enabled)
				}
				const fs = yield* FileSystem.FileSystem
				const text =
					file === "-"
						? yield* Effect.promise(() => new Response(Bun.stdin.stream()).text())
						: yield* fs.readFileString(file)
				yield* saveMod(text, enabled)
			}),
	).pipe(Command.withDescription("Install or replace a Bark mod (asks the user; --watch to follow edits)")),
	mod_delete: Command.make("unmod", { id: Argument.String("id") }, ({ id }) =>
		run((client) => client("mod_delete", { id })).pipe(Effect.andThen(printOk)),
	).pipe(Command.withDescription("Remove a Bark mod (asks the user)")),
}
