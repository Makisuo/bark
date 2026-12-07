import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { LittleArcId } from "@bark/protocol"
import "./styles.css"

const root = document.getElementById("app")
if (root === null) throw new Error("index.html has no #app element")

// One build, three pages: the shell loads it again with `?view=overlay` for the view it lays over the page,
// which holds the command palette and the site controls, and with `?view=little&id=…` for a Little Arc's
// toolbar. Each view is loaded on its own so the main window and Little Arc never parse overlays or WebGL.
const search = new URLSearchParams(location.search)
const view = search.get("view")
if (view !== null) document.documentElement.dataset.view = view

const mount = Effect.gen(function* () {
	if (view === "overlay") {
		const { Overlay } = yield* Effect.promise(() => import("./Overlay.ts"))
		return yield* Layer.launch(BrowserHost.mount(Overlay, {}, root))
	}
	if (view === "little") {
		const { LittleArc } = yield* Effect.promise(() => import("./LittleArc.ts"))
		return yield* Layer.launch(
			BrowserHost.mount(LittleArc, { id: LittleArcId.make(search.get("id") ?? "") }, root),
		)
	}
	const { App } = yield* Effect.promise(() => import("./App.ts"))
	return yield* Layer.launch(BrowserHost.mount(App, {}, root))
})

Effect.runFork(mount)
