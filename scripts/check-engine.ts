/** Reject transitive dependencies on a concrete host, even through service definitions. */
const result = await Bun.build({
	entrypoints: [
		"apps/shell/src/runtime.ts",
		"apps/shell/src/control/Control.ts",
		"apps/shell/src/engine/portable/platform.ts",
		"apps/shell/src/engine/portable/memory.ts",
	],
	target: "node",
	write: false,
	plugins: [
		{
			name: "host-boundary",
			setup(build) {
				build.onResolve({ filter: /^(electron(?:$|\/|-)|.*\/engine\/electron\/)/ }, (args) => {
					throw new Error(args.importer + " depends on the Electron host through " + args.path)
				})
			},
		},
	],
})
if (!result.success) throw new AggregateError(result.logs)
console.log("Browser, control and the in-memory host built without Electron")
