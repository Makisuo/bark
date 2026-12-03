/**
 * Renders the page into the HTML Vite built, so `dist/index.html` holds the page's words and its head as
 * it arrives, before any script runs, and `src/main.ts` hydrates what is already there:
 *
 *   vite build && bun scripts/prerender.ts
 */
import { HtmlServer } from "@effect/ui/html"
import { Effect } from "effect"
import { Page } from "../src/Page.ts"

const file = new URL("../dist/index.html", import.meta.url).pathname

function fail(message: string): never {
	console.error(message)
	process.exit(1)
}

const built = await Bun.file(file).text()
// `static` marks the HTML as built ahead of time rather than rendered for this request.
const page = await Effect.runPromise(HtmlServer.renderToHtml(Page, {}, { static: true }))
if (page.model === undefined) fail("the page failed to render")

/** Each place the page goes in `index.html`, and what goes there. Functions, so a `$` in it stays a `$`. */
const places: ReadonlyArray<readonly [string, () => string]> = [
	["<html>", () => `<html ${page.htmlAttributes}>`],
	["<!--head-->", () => page.head],
	['<div id="app"></div>', () => `<div id="app">${page.html}</div>`],
	[
		"<!--state-->",
		() => `<script type="application/json" id="state">${HtmlServer.serializeState(page.state)}</script>`,
	],
]

const rendered = places.reduce((html, [place, content]) => {
	if (!html.includes(place)) fail(`dist/index.html has no ${place} to render into`)
	return html.replace(place, content)
}, built)

await Bun.write(file, rendered)
console.log(`prerendered ${file}`)
