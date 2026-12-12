/**
 * Bundle a mod's component without running it. The sibling mod.json describes its other contributions.
 *
 *     bun run mod:pack path/to/widget.ts             write <id>.bark.json beside it
 *     bun run mod:pack path/to/widget.ts --install   and ask the running Bark to install it
 *     bun run mod:pack path/to/widget.ts --watch     and again on every change in its directory
 */
import { format } from "oxfmt"
import { watch as watchFiles } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { modProblem, parseMod } from "../packages/protocol/src/mod.ts"

const args = process.argv.slice(2)
const entry = args.find((arg) => !arg.startsWith("--"))
if (!entry) throw new Error("Usage: bun run mod:pack path/to/widget.ts [--install] [--watch]")
const watching = args.includes("--watch")
const installing = watching || args.includes("--install")
const directory = dirname(resolve(entry))
const cli = join(import.meta.dir, "../apps/cli/src/main.ts")

/** Builds the bundle into the manifest and writes it beside the entry; gives the file written. */
const pack = async () => {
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
	if (!bundle || result.outputs.length !== 1)
		throw new Error("Bundle styles and assets inline in the widget")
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
	return output
}

/** Asks the running Bark to install the file, through the same request and approval as `bark mod`. */
const install = async (output: string) => {
	const child = Bun.spawn(["bun", cli, "mod", output], { stdout: "inherit", stderr: "inherit" })
	return (await child.exited) === 0
}

const once = async () => {
	const output = await pack()
	console.log(output)
	if (installing) return install(output)
	return true
}

if (!watching) {
	if (!(await once())) process.exit(1)
} else {
	let running = false
	let again = false
	let timer: ReturnType<typeof setTimeout> | undefined
	// One build at a time; changes during a build start one more when it ends.
	const rebuild = async () => {
		if (running) {
			again = true
			return
		}
		running = true
		try {
			await once()
		} catch (error) {
			console.error(error instanceof Error ? error.message : error)
		}
		running = false
		if (again) {
			again = false
			void rebuild()
		}
	}
	await rebuild()
	console.error(`Watching ${relative(process.cwd(), directory) || "."}. Press Ctrl+C to stop.`)
	watchFiles(directory, { recursive: true }, (_, file) => {
		// The packed manifest is this script's own output, and dependencies are not the mod's source.
		if (!file || file.endsWith(".bark.json") || file.split(/[\\/]/).includes("node_modules")) return
		clearTimeout(timer)
		timer = setTimeout(() => void rebuild(), 150)
	})
}
