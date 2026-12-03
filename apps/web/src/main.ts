import { BrowserHost, HtmlHydrate } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { Page } from "./Page.ts"
import "./styles.css"

const root = document.getElementById("app")
if (root === null) throw new Error("index.html has no #app element")

// The built page arrives rendered, with the state `scripts/prerender.ts` left beside it, and is hydrated.
// The dev server's page arrives empty and is mounted.
const state = document.getElementById("state")?.textContent ?? null

Effect.runFork(
	Layer.launch(
		state === null
			? BrowserHost.mount(Page, {}, root)
			: HtmlHydrate.hydrate(Page, {}, root, JSON.parse(state)),
	),
)
