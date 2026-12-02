import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { App } from "./App.ts"
import { Overlay } from "./Overlay.ts"
import "./styles.css"

const root = document.getElementById("app")
if (root === null) throw new Error("index.html has no #app element")

// One build, two pages: the shell loads it again with `?view=overlay` for the view it lays over the page,
// which holds the command palette and the site controls.
const overlay = new URLSearchParams(location.search).get("view") === "overlay"
if (overlay) document.documentElement.dataset.view = "overlay"

const page = overlay
	? Layer.launch(BrowserHost.mount(Overlay, {}, root))
	: Layer.launch(BrowserHost.mount(App, {}, root))

Effect.runFork(page)
