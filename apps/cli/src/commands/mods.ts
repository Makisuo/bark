import { ControlError } from "@bark/control"
import { modProblem, parseMod } from "@bark/protocol"
import { Effect, FileSystem, Result } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { optional, print, printOk, run } from "./shared.ts"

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
		},
		({ file, state }) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem
				const text =
					file === "-"
						? yield* Effect.promise(() => new Response(Bun.stdin.stream()).text())
						: yield* fs.readFileString(file)
				const result = parseMod(text)
				if (Result.isFailure(result))
					return yield* new ControlError({ reason: "Invalid", message: result.failure.message })
				const manifest = result.success
				const problem = modProblem(manifest)
				if (problem) return yield* new ControlError({ reason: "Invalid", message: problem })
				const setting = optional(state)
				const mod = yield* run((client) =>
					client("mod_save", {
						manifest,
						enabled: setting === undefined ? undefined : setting === "on",
					}),
				)
				yield* print(mod, () => `Saved ${manifest.name} (${mod.enabled ? "on" : "off"})`)
			}),
	).pipe(Command.withDescription("Install or replace a Bark mod (asks the user)")),
	mod_delete: Command.make("unmod", { id: Argument.String("id") }, ({ id }) =>
		run((client) => client("mod_delete", { id })).pipe(Effect.andThen(printOk)),
	).pipe(Command.withDescription("Remove a Bark mod (asks the user)")),
}
