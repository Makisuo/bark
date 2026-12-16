import { isBuiltin } from "node:module"
import { dirname, relative, resolve } from "node:path"
import { parseSync, Visitor } from "oxc-parser"

// Check every source file, including type-only dependencies that disappear from the bundle.
// Each platform entry point wires the renderer, engine and desktop together.
const roots = [
	"apps/ui/src",
	"apps/shell/src",
	"packages/browser-state/src",
	"packages/protocol/src",
	"packages/engine/src",
	"packages/mod-ui/src",
	"packages/control/src",
]
const layer = (file: string) => {
	if (file.startsWith("packages/mod-ui/examples/") && file.endsWith(".bark.json")) return "mod-ui"
	if (file === "apps/shell/src/macos/main.ts" || file === "apps/shell/src/desktop/main.ts") return "entry"
	// Where the running executable's files are: every layer of the shell that reads them finds them here.
	if (file === "apps/shell/src/app-directory.ts") return "app-directory"
	// The model fuzzer (`docs/fuzzing.md`) drives the browser over the memory engines, as the play tests and
	// their shared helpers (`link-play.ts`) do.
	if (
		file === "apps/ui/src/rune/flow.ts" ||
		file === "apps/ui/src/test-browser-play.ts" ||
		file === "apps/ui/src/link-play.ts" ||
		file.startsWith("apps/ui/src/fuzz/")
	)
		return "integration-test"
	if (file.startsWith("apps/shell/src/rune/")) return "host"
	if (file === "apps/shell/src/macos/Updater.ts") return "updater"
	if (file === "apps/shell/src/desktop/smoke.ts") return "desktop-smoke"
	if (file.startsWith("apps/shell/src/desktop/")) return "desktop/native"
	if (file === "apps/shell/src/sync/host.ts") return "sync-host"
	if (file.startsWith("apps/shell/src/macos/")) return "desktop"
	if (/^apps\/shell\/src\/(windows|linux)\//.test(file)) return "desktop/" + file.split("/")[3]
	if (file === "apps/shell/src/engine/portable/test-browser.ts") return "test-host"
	if (file.startsWith("apps/shell/src/engine/trial/")) return "trial"
	if (file.startsWith("apps/shell/src/engine/")) {
		const adapter = file.split("/")[4]
		return !adapter || adapter.endsWith(".ts") || adapter === "portable" || adapter === "webauthn"
			? "portable"
			: "adapter/" + adapter
	}
	if (file.startsWith("apps/shell/src/")) return "browser"
	if (file.startsWith("apps/ui/src/rune/")) return "rune"
	if (file.startsWith("apps/ui/src/")) return "ui"
	if (/^packages\/[^/]+\/src\//.test(file)) return file.split("/")[1]
	return undefined
}
const allowed = new Map<string, ReadonlyArray<string>>([
	["browser", ["browser-state", "engine", "control", "sync-host"]],
	["ui", ["mod-ui"]],
	["rune", ["ui", "mod-ui"]],
	["portable", ["engine"]],
	["adapter", ["portable", "engine"]],
	["desktop", ["portable", "engine", "sync-host"]],
	["updater", ["browser", "engine"]],
	["host", ["sync-host", "browser", "portable", "engine", "ui", "rune", "trial"]],
	["desktop-smoke", ["desktop/native", "portable", "adapter/chromium"]],
	["test-host", ["browser", "portable", "engine", "trial", "adapter/chromium"]],
	// Trials run the browser against the engines a build really has, as the host does: they wire Chromium's
	// adapter beside the memory host's WebKit, and the smoke launcher asks the macOS build which it has.
	["trial", ["browser", "portable", "engine", "adapter/chromium", "desktop"]],
	["integration-test", ["test-host", "browser", "portable", "trial", "ui", "rune"]],
])
const errors: string[] = []
const shared = new Set(["ui", "browser-state", "protocol", "engine", "mod-ui"])
const scan = new Bun.Transpiler({ loader: "ts" })
for (const root of roots) {
	for await (const name of new Bun.Glob("**/*.ts").scan(root)) {
		if (name.endsWith(".test.ts")) continue
		const file = root + "/" + name.replaceAll("\\", "/")
		const from = layer(file)
		if (!from || from === "entry") continue
		const source = await Bun.file(file).text()
		const parsed = parseSync(file, source)
		if (parsed.errors.length) throw new AggregateError(parsed.errors, file)
		const imports = new Set([
			...parsed.module.staticImports.map((entry) => entry.moduleRequest.value),
			...parsed.module.staticExports.flatMap(({ entries }) =>
				entries.flatMap(({ moduleRequest }) => (moduleRequest ? [moduleRequest.value] : [])),
			),
			...scan.scanImports(source).map((entry) => entry.path),
		])
		// The bundler drops inline import types. Reject computed paths that cannot be checked.
		new Visitor({
			TSImportType: ({ source }) => {
				if (source.type === "Literal" && typeof source.value === "string") imports.add(source.value)
				else errors.push(file + " has an unresolved type import")
			},
			ImportExpression: ({ source }) => {
				if (source.type === "Literal" && typeof source.value === "string") imports.add(source.value)
				else errors.push(file + " has a computed import")
			},
		}).visit(parsed.program)
		for (const specifier of imports) {
			if (
				specifier === "electron" ||
				(shared.has(from) &&
					(isBuiltin(specifier) ||
						/^(?:bun(?:$|:)|@effect\/platform-(?:node|bun)(?:$|[-/]))/.test(specifier)))
			) {
				errors.push(file + " imports " + specifier)
				continue
			}
			if (!specifier.startsWith(".") && !specifier.startsWith("@bark/")) continue
			const target = relative(
				process.cwd(),
				Bun.resolveSync(specifier, resolve(dirname(file))),
			).replaceAll("\\", "/")
			const to = layer(target)
			if (
				to === from ||
				to === "protocol" ||
				(to === "app-directory" && !shared.has(from)) ||
				(to && allowed.get(from.split("/")[0] ?? from)?.includes(to))
			)
				continue
			errors.push(file + " imports " + target)
		}
	}
}

// Swift modules are compiled separately on the Mac. Also catch a direct framework import on Linux.
const swiftImport =
	/^\s*(?:(?:@\w+|public|internal|private|fileprivate|package)\s+)*import\s+(?:(?:typealias|struct|class|enum|protocol|let|var|func)\s+)?(\w+)/gm
for (const root of ["apps/ui/native/rune", "apps/shell/native"]) {
	for await (const name of new Bun.Glob("**/*.swift").scan(root)) {
		const file = root + "/" + name.replaceAll("\\", "/")
		if (file === "apps/shell/native/macos/Compose.swift") continue
		const desktop = file.startsWith("apps/shell/native/macos/")
		const renderer = root === "apps/ui/native/rune"
		const source = await Bun.file(file).text()
		for (const [, module] of source.matchAll(swiftImport)) {
			// The desktop, engine and renderer each compile against BarkHost alone.
			if (
				(module === "WebKit" && (desktop || renderer)) ||
				(module?.startsWith("Bark") && (module !== "BarkHost" || name === "macos/Host.swift"))
			)
				errors.push(file + " imports " + module)
		}
	}
}
if (errors.length) throw new Error("Host boundary violations\n" + errors.join("\n"))
console.log("Browser, renderer and page engine imports checked")

/** The reducer and saved tab formats must work outside the shell, without a native host. */
const state = await Bun.build({
	entrypoints: ["packages/browser-state/src/store.ts", "packages/browser-state/src/layout-prefs.ts"],
	target: "browser",
	write: false,
	plugins: [
		{
			name: "state-boundary",
			setup(build) {
				build.onResolve({ filter: /^(node:|@bark\/(engine|shell|ui)\b|.*\/apps\/)/ }, (args) => {
					throw new Error(args.importer + " depends on a host through " + args.path)
				})
			},
		},
	],
})
if (!state.success) throw new AggregateError(state.logs)
console.log("Browser state built without a native host")
