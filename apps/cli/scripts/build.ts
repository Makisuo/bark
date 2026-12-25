/**
 * Compiles `bark` to one executable: `bun apps/cli/scripts/build.ts <outfile>`. It is compiled ahead of time,
 * as the shell is (`apps/shell/scripts/rune.ts`): about half the size of `bun build --compile`'s, which every
 * update downloads, and it starts sooner. It is for the platform it is built on.
 */
import { join } from "node:path"

const outfile = process.argv[2]
if (outfile === undefined) throw new Error("Usage: build.ts <outfile>")
// An older Bun takes no notice of `aot`, and would make the large executable without a word.
if (!Bun.semver.satisfies(Bun.version, ">=1.5.0"))
	throw new Error(`bark compiles with Bun 1.5 or later (bun upgrade --canary); this is ${Bun.version}`)

const built = await Bun.build({
	entrypoints: [join(import.meta.dir, "../src/main.ts")],
	// `bark` runs in any folder, someone else's checkout too: that folder's `.env` must not choose which Bark
	// it drives, nor its `bunfig.toml` run a script.
	// SAFETY: `aot` is Bun's ahead-of-time compiler (Bun 1.5, checked above), which @types/bun does not
	// describe yet; the rest is CompileBuildOptions as typed.
	compile: { outfile, aot: true, autoloadDotenv: false, autoloadBunfig: false } as Bun.CompileBuildOptions,
})
if (!built.success) throw new AggregateError(built.logs)
