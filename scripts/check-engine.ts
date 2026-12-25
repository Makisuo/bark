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
	if (
		file === "apps/shell/src/macos/main.ts" ||
		file === "apps/shell/src/macos/smoke.ts" ||
		file === "apps/shell/src/macos/application.ts" ||
		file === "apps/shell/src/desktop/main.ts"
	)
		return "entry"
	// The smoke run's checks of Bark on Rune: only its entry point provides them, and nothing of the shell
	// imports them.
	if (file.startsWith("apps/shell/src/smoke/")) return "rune-smoke"
	// Where the running executable's files are: every layer of the shell that reads them finds them here.
	if (file === "apps/shell/src/app-directory.ts") return "app-directory"
	// The model fuzzer (`docs/fuzzing.md`) drives the browser over the memory engines, as the play tests and
	// their shared helpers (`link-play.ts`) do. So does the flows' benchmark.
	if (
		file === "apps/ui/src/rune/flow.ts" ||
		file === "apps/ui/src/rune/flow-bench.ts" ||
		file === "apps/ui/src/test-browser-play.ts" ||
		file === "apps/ui/src/link-play.ts" ||
		file.startsWith("apps/ui/src/fuzz/")
	)
		return "integration-test"
	if (file.startsWith("apps/shell/src/rune/")) return "host"
	if (file === "apps/shell/src/macos/platform.ts") return "mac-platform"
	if (file === "apps/shell/src/macos/Updater.ts") return "updater"
	if (file === "apps/shell/src/desktop/platform.ts") return "desktop-platform"
	if (file === "apps/shell/src/desktop/smoke.ts") return "desktop-smoke"
	if (file.startsWith("apps/shell/src/desktop/")) return "desktop/native"
	if (file === "apps/shell/src/sync/host.ts") return "sync-host"
	if (file.startsWith("apps/shell/src/macos/")) return "desktop"
	if (/^apps\/shell\/src\/(windows|linux)\//.test(file)) return "desktop/" + file.split("/")[3]
	// Tests' whole browser over the memory engines, and an agent connected to one.
	if (
		file === "apps/shell/src/engine/portable/test-browser.ts" ||
		file === "apps/shell/src/control/test-agent.ts"
	)
		return "test-host"
	if (file.startsWith("apps/shell/src/engine/trial/")) return "trial"
	if (file.startsWith("apps/shell/src/content/")) return "content"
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
	["content", ["engine"]],
	["portable", ["engine", "content"]],
	["adapter", ["portable", "engine", "content"]],
	["desktop", ["portable", "engine", "sync-host"]],
	["updater", ["browser", "engine"]],
	["mac-platform", ["host", "desktop", "browser", "portable", "engine", "updater"]],
	["host", ["content", "sync-host", "browser", "portable", "engine", "ui", "rune", "trial"]],
	["desktop-platform", ["desktop/native", "browser", "portable", "host"]],
	["desktop-smoke", ["content", "desktop/native", "portable", "adapter/chromium"]],
	["test-host", ["browser", "control", "portable", "engine", "trial", "adapter/chromium"]],
	// Trials run the browser against the engines a build really has, as the host does: they wire Chromium's
	// adapter beside the memory host's WebKit, and the smoke launcher asks the macOS build which it has.
	["trial", ["browser", "portable", "engine", "adapter/chromium", "desktop"]],
	["rune-smoke", ["host", "trial", "browser", "portable", "engine", "rune", "ui"]],
	["integration-test", ["test-host", "browser", "portable", "trial", "ui", "rune"]],
])
const shared = new Set(["ui", "browser-state", "protocol", "engine", "mod-ui"])
const BROWSER_FACADE = "apps/shell/src/browser.ts"
/**
 * Strict topological order of the Effect services that compose `apps/shell/src/browser.ts`.
 * A browser service may only import services with a strictly smaller rank, and no non-test file
 * outside this ranked graph may import an internal browser service.
 */
const browserServiceRank = new Map<string, number>([
	["apps/shell/src/browser/BrowserRuntime.ts", 0],
	["apps/shell/src/browser/BrowserPrefs.ts", 1],
	["apps/shell/src/browser/AgentControl.ts", 2],
	["apps/shell/src/browser/WindowChrome.ts", 2],
	["apps/shell/src/browser/ProfileRegistry.ts", 3],
	["apps/shell/src/browser/TabStore.ts", 4],
	["apps/shell/src/browser/PageLifecycle.ts", 5],
	["apps/shell/src/browser/SecondaryWindows.ts", 6],
	["apps/shell/src/browser/SiteControls.ts", 7],
	["apps/shell/src/browser/ExtensionsAndMods.ts", 7],
	["apps/shell/src/browser/TabMaintenance.ts", 7],
	["apps/shell/src/browser/ApplicationCommands.ts", 8],
	["apps/shell/src/browser/NavigationCommands.ts", 8],
	["apps/shell/src/browser/BrowserHistory.ts", 8],
	["apps/shell/src/browser/BrowserImports.ts", 9],
	["apps/shell/src/browser/WorkspaceProjection.ts", 9],
	["apps/shell/src/browser/StateProjection.ts", 10],
	["apps/shell/src/browser/CommandDispatcher.ts", 11],
	[BROWSER_FACADE, 12],
])

const collectImports = (
	file: string,
	source: string,
	extra: Iterable<string> = [],
): { readonly imports: Set<string>; readonly errors: Array<string> } => {
	const parsed = parseSync(file, source)
	if (parsed.errors.length) throw new AggregateError(parsed.errors, file)
	const errors: Array<string> = []
	const imports = new Set<string>([
		...parsed.module.staticImports.map((entry) => entry.moduleRequest.value),
		...parsed.module.staticExports.flatMap(({ entries }) =>
			entries.flatMap(({ moduleRequest }) => (moduleRequest ? [moduleRequest.value] : [])),
		),
		...extra,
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
	return { imports, errors }
}

export const checkBrowserServiceImport = (file: string, target: string): string | undefined => {
	const fromRank = browserServiceRank.get(file)
	const toRank = browserServiceRank.get(target)
	if (fromRank !== undefined && toRank !== undefined && toRank >= fromRank) {
		return file + " violates browser service DAG by importing " + target
	}
	if (fromRank === undefined && toRank !== undefined) {
		if (target !== BROWSER_FACADE) {
			return file + " imports internal browser service " + target
		}
		if (file.startsWith("apps/shell/src/browser/")) {
			return file + " helper imports browser facade " + target
		}
	}
	return undefined
}

export const checkBrowserServiceSource = (
	file: string,
	source: string,
	resolveTarget: (specifier: string, file: string) => string,
): Array<string> => {
	const { imports, errors } = collectImports(file, source)
	for (const specifier of imports) {
		if (!specifier.startsWith(".") && !specifier.startsWith("@bark/")) continue
		const violation = checkBrowserServiceImport(file, resolveTarget(specifier, file))
		if (violation) errors.push(violation)
	}
	return errors
}

if (import.meta.main) {
	const errors: Array<string> = []
	const scan = new Bun.Transpiler({ loader: "ts" })
	for (const root of roots) {
		for await (const name of new Bun.Glob("**/*.ts").scan(root)) {
			if (name.endsWith(".test.ts")) continue
			const file = root + "/" + name.replaceAll("\\", "/")
			const from = layer(file)
			if (!from) continue
			const source = await Bun.file(file).text()
			const collected = collectImports(
				file,
				source,
				scan.scanImports(source).map((entry) => entry.path),
			)
			errors.push(...collected.errors)
			for (const specifier of collected.imports) {
				if (
					from !== "entry" &&
					(specifier === "electron" ||
						(shared.has(from) &&
							(isBuiltin(specifier) ||
								/^(?:bun(?:$|:)|@effect\/platform-(?:node|bun)(?:$|[-/]))/.test(specifier))))
				) {
					errors.push(file + " imports " + specifier)
					continue
				}
				if (!specifier.startsWith(".") && !specifier.startsWith("@bark/")) continue
				const target = relative(
					process.cwd(),
					Bun.resolveSync(specifier, resolve(dirname(file))),
				).replaceAll("\\", "/")
				const serviceError = checkBrowserServiceImport(file, target)
				if (serviceError) {
					errors.push(serviceError)
					continue
				}
				if (from === "entry") continue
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
}
