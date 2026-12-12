/** Bundle a sidebar component without running it. The sibling mod.json describes its other contributions. */
import { format } from "oxfmt"
import { dirname, join, resolve } from "node:path"
import { modProblem, parseMod } from "../packages/protocol/src/mod.ts"

const entry = process.argv[2]
if (!entry) throw new Error("Usage: bun run mod:pack path/to/widget.ts")
const directory = dirname(resolve(entry))
const manifest = await Bun.file(join(directory, "mod.json")).json()
const widget = manifest.ui ?? manifest.sidebar?.widget
if (!widget) throw new Error("Add ui with at least one view or sidebar.widget with a height to mod.json")
const result = await Bun.build({
	entrypoints: [resolve(entry)],
	target: "browser",
	format: "iife",
	// Let a mod live outside this checkout while using the same typed runtime shim as the examples.
	plugins: [
		{
			name: "bark-mod-ui",
			setup(build) {
				build.onResolve({ filter: /^@bark\/mod-ui$/ }, () => ({
					path: join(import.meta.dir, "../packages/mod-ui/src/index.ts"),
				}))
			},
		},
	],
})
if (!result.success) throw new AggregateError(result.logs, "Widget build failed")
const [bundle] = result.outputs
if (!bundle || result.outputs.length !== 1) throw new Error("Bundle styles and assets inline in the widget")
// Print readable JavaScript without the bundler's comments containing local file paths.
widget.source = new Bun.Transpiler({ loader: "js" }).transformSync(await bundle.text())
if (widget.source.length > 32768)
	throw new Error("Widget exceeds 32,768 characters. Import Effect UI through @bark/mod-ui.")
const parsed = parseMod(JSON.stringify(manifest))
if (parsed._tag === "Failure") throw parsed.failure
const problem = modProblem(parsed.success)
if (problem) throw new Error(problem)
const output = join(directory, parsed.success.id + ".bark.json")
const resultJson = await format(output, JSON.stringify(parsed.success, null, "\t"), {
	useTabs: true,
	tabWidth: 4,
	printWidth: 110,
})
if (resultJson.errors.length) throw new Error("Could not format the packaged manifest")
await Bun.write(output, resultJson.code)
console.log(output)
