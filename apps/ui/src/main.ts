import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer, Schema } from "effect"
import { LittleArcId } from "@bark/protocol"
import "./styles.css"

const root = document.getElementById("app")
if (root === null) throw new Error("index.html has no #app element")

// Each window loads just its own entry point. The shell sets the query for an overlay, sidebar panel, Little Arc
// toolbar, or detached mod command. The main window loads without a view parameter.
const search = new URLSearchParams(location.search)
const view = search.get("view")
if (view !== null) document.documentElement.dataset.view = view
// Listen before the sidebar asks for its first state. A hidden view can report zero for outerWidth.
if (view === "sidebar")
	window.bark?.onWindowWidth((width) => {
		if (Schema.is(Schema.Int)(width) && width > 0) root.style.setProperty("--window-width", `${width}px`)
	})

const mount = Effect.gen(function* () {
	if (view === "overlay") {
		const { Overlay } = yield* Effect.promise(() => import("./Overlay.ts"))
		return yield* Layer.launch(BrowserHost.mount(Overlay, {}, root))
	}
	if (view === "mod") {
		const { ModWindow } = yield* Effect.promise(() => import("./ModWindow.ts"))
		return yield* Layer.launch(
			BrowserHost.mount(
				ModWindow,
				{ id: search.get("id") ?? "", command: search.get("command") ?? "" },
				root,
			),
		)
	}
	if (view === "little") {
		const { LittleArc } = yield* Effect.promise(() => import("./LittleArc.ts"))
		return yield* Layer.launch(
			BrowserHost.mount(LittleArc, { id: LittleArcId.make(search.get("id") ?? "") }, root),
		)
	}
	const { App } = yield* Effect.promise(() => import("./App.ts"))
	return yield* Layer.launch(BrowserHost.mount(App, { sidebarPanel: view === "sidebar" }, root))
})

Effect.runFork(mount)
