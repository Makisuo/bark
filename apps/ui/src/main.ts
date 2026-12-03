import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { LittleArcId } from "@bark/protocol"
import { App } from "./App.ts"
import { LittleArc } from "./LittleArc.ts"
import { Overlay } from "./Overlay.ts"
import "./styles.css"

const root = document.getElementById("app")
if (root === null) throw new Error("index.html has no #app element")

// One build, three pages: the shell loads it again with `?view=overlay` for the view it lays over the page,
// which holds the command palette and the site controls, and with `?view=little&id=…` for a Little Arc's
// toolbar.
const search = new URLSearchParams(location.search)
const view = search.get("view")
if (view !== null) document.documentElement.dataset.view = view

const page =
	view === "overlay"
		? Layer.launch(BrowserHost.mount(Overlay, {}, root))
		: view === "little"
			? Layer.launch(
					BrowserHost.mount(LittleArc, { id: LittleArcId.make(search.get("id") ?? "") }, root),
				)
			: Layer.launch(BrowserHost.mount(App, {}, root))

Effect.runFork(page)
