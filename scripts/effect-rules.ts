/**
 * Fails when `tsconfig.base.json` does not hold every Effect language-service rule at error. The rule list
 * is @effect/tsgo's strict Oxlint preset, which names each rule the installed version ships, so a rule a
 * newer version adds fails `bun run typecheck` until it is listed rather than running at its default.
 */

const root = new URL("../", import.meta.url)
const strict = await Bun.file(new URL("node_modules/@effect/tsgo/oxlint-presets/strict.json", root)).json()
const base = Bun.JSONC.parse(await Bun.file(new URL("tsconfig.base.json", root)).text())

const camel = (rule: string) =>
	rule.replace(/^effecttsgo\//, "").replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())

const shipped: ReadonlyArray<string> = Object.keys(strict.rules).map(camel)
const severity: Record<string, string> = base.compilerOptions.plugins[0].diagnosticSeverity ?? {}

const missing = shipped.filter((rule) => severity[rule] !== "error")
const unknown = Object.keys(severity).filter((rule) => !shipped.includes(rule))

if (missing.length > 0 || unknown.length > 0) {
	if (missing.length > 0) console.error(`Not at "error" in tsconfig.base.json: ${missing.join(", ")}`)
	if (unknown.length > 0) console.error(`Not an @effect/tsgo rule: ${unknown.join(", ")}`)
	process.exit(1)
}
