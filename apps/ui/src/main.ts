import { BrowserHost } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { App } from "./App.ts"
import { Palette } from "./Palette.ts"
import "./styles.css"

const root = document.getElementById("app")
if (root === null) throw new Error("index.html has no #app element")

// One build, two pages: the shell loads it again with `?view=palette` for the command palette's view.
const palette = new URLSearchParams(location.search).get("view") === "palette"
if (palette) document.documentElement.dataset.view = "palette"

const page = palette
	? Layer.launch(BrowserHost.mount(Palette, {}, root))
	: Layer.launch(BrowserHost.mount(App, {}, root))

Effect.runFork(page)
