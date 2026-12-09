/** Scripts that drive Bark through the control API. */
import { apiReference } from "@bark/control/reference"
import { Console, Effect, FileSystem } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { join } from "node:path"
import { run, optional } from "./shared.ts"

/** All of stdin, as text. */
const readStdin = Effect.promise(() => new Response(Bun.stdin.stream()).text())

export const codeCommands = {
	run_code: Command.make(
		"run",
		{
			file: Argument.String("file").pipe(
				Argument.withDescription("The script, or - to read it from stdin"),
			),
			timeout: Flag.Int("timeout").pipe(
				Flag.withDescription("Milliseconds, default 60000"),
				Flag.optional,
			),
			reference: Flag.Boolean("reference").pipe(
				Flag.withDescription("Print the bark API the script can use, and run nothing"),
				Flag.withDefault(false),
			),
		},
		({ file, timeout: limit, reference }) =>
			Effect.gen(function* () {
				if (reference) return yield* Console.log(apiReference())
				const fs = yield* FileSystem.FileSystem
				const code = file === "-" ? yield* readStdin : yield* fs.readFileString(file)
				const result = yield* run((client) => client("run_code", { code, timeout: optional(limit) }))
				for (const line of result.logs) yield* Console.error(line)
				if (result.images.length > 0) {
					const dir = yield* fs.makeTempDirectory({ prefix: "bark-run-" })
					for (const [index, image] of result.images.entries()) {
						const name = join(
							dir,
							`image-${index + 1}.${image.format === "jpeg" ? "jpg" : image.format}`,
						)
						yield* fs.writeFile(name, image.image)
						yield* Console.error(`[image ${index + 1}] ${image.label}: ${name}`)
					}
				}
				yield* Console.log(result.value)
			}),
	).pipe(
		Command.withDescription(
			"Run a script against Bark: bark.<request>(payload) for every request (see --reference), sandboxed in Bark",
		),
	),
}
