/**
 * Compiles `bark` to one executable: `bun apps/cli/scripts/build.ts <outfile>`. It is compiled ahead of time,
 * as the shell is (`apps/shell/scripts/rune.ts`): about half the size of `bun build --compile`'s, which every
 * update downloads, and it starts sooner. It is for the platform it is built on.
 */
import { join } from "node:path"

const outfile = process.argv[2]
if (outfile === undefined) throw new Error("Usage: build.ts <outfile>")

const built = await Bun.build({
	entrypoints: [join(import.meta.dir, "../src/main.ts")],
	// SAFETY: `aot` is Bun's ahead-of-time compiler (Bun 1.5), which @types/bun does not describe yet; the
	// rest is CompileBuildOptions as typed.
	compile: { outfile, aot: true } as Bun.CompileBuildOptions,
	minify: { syntax: true },
})
if (!built.success) throw new AggregateError(built.logs)
