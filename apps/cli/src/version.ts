/**
 * The CLI's version, which is Bark's: the two ship together, and the release bumps the version in the
 * shell's `package.json`. `bun build --compile` bundles the JSON, so the binary carries it.
 */
import shell from "@bark/shell/package.json" with { type: "json" }

export const VERSION: string = shell.version
