import { $ } from "bun"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveStyle, type Style } from "../packages/mod-ui/src/style.ts"

const stack = { padding: "xs", gap: "md", background: "key", radius: "sm" } satisfies Style
const fixtures = {
	display: resolveStyle({ font: "display", foreground: "muted" }),
	row: resolveStyle({ ...stack, layout: "row" }),
	column: resolveStyle({ ...stack, layout: "column" }),
	tile: resolveStyle({ height: 44, expand: true, background: "text", foreground: "palette" }),
}

const swift = Bun.which("swiftc")
if (process.platform !== "darwin" || !swift)
	throw new Error("The SwiftUI check requires macOS and the Swift compiler.")
const native = join(import.meta.dir, "../packages/mod-ui/native")
const directory = await mkdtemp(join(tmpdir(), "bark-styles-"))
try {
	const check = join(directory, "check")
	await $`${swift} ${native}/BarkStyle.swift ${native}/Check.swift -o ${check}`
	await $`${check} < ${Buffer.from(JSON.stringify(fixtures))}`
} finally {
	await rm(directory, { recursive: true, force: true })
}
