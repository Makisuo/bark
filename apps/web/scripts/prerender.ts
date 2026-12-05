/**
 * Renders the pages into the HTML Vite built, so each holds its words and its head as it arrives, before
 * any script runs:
 *
 *   vite build && bun scripts/prerender.ts
 *
 * The landing page goes into `dist/index.html`, and `src/main.ts` hydrates what is already there. The
 * privacy policy goes into `dist/privacy.html`, from the same HTML with its styles but without the script,
 * since nothing on it is touched; Cloudflare serves it at `/privacy`.
 */
import { HtmlServer } from "@effect/ui/html"
import { Effect } from "effect"
import { Page } from "../src/Page.ts"
import { Privacy } from "../src/Privacy.ts"

const dist = (name: string) => new URL(`../dist/${name}`, import.meta.url).pathname

function fail(message: string): never {
	console.error(message)
	process.exit(1)
}

/** The script Vite adds to load the app, which the privacy policy goes without. */
const MODULE_SCRIPT = /<script type="module"[^>]*><\/script>\s*/

const built = await Bun.file(dist("index.html")).text()

/** What a render gives, as far as the HTML needs it. */
interface Rendered {
	readonly htmlAttributes: string
	readonly head: string
	readonly html: string
	readonly model: unknown
}

/**
 * Puts a rendered page into `template` and writes it to `dist/<name>`, with `state` beside it to hydrate it
 * from, or nothing for a page that is not hydrated.
 */
const write = async (name: string, template: string, page: Rendered, state: string) => {
	if (page.model === undefined) fail(`${name} failed to render`)
	/** Each place the page goes, and what goes there. Functions, so a `$` in it stays a `$`. */
	const places: ReadonlyArray<readonly [string, () => string]> = [
		["<html>", () => `<html ${page.htmlAttributes}>`],
		["<!--head-->", () => page.head],
		['<div id="app"></div>', () => `<div id="app">${page.html}</div>`],
		["<!--state-->", () => state],
	]
	const rendered = places.reduce((html, [place, content]) => {
		if (!html.includes(place)) fail(`the built HTML has no ${place} to render ${name} into`)
		return html.replace(place, content)
	}, template)
	await Bun.write(dist(name), rendered)
	console.log(`prerendered ${dist(name)}`)
}

// `static` marks the HTML as built ahead of time rather than rendered for this request.
const page = await Effect.runPromise(HtmlServer.renderToHtml(Page, {}, { static: true }))
const privacy = await Effect.runPromise(HtmlServer.renderToHtml(Privacy, {}, { static: true }))

if (!MODULE_SCRIPT.test(built)) fail("the built HTML has no module script to leave out of privacy.html")
await write("privacy.html", built.replace(MODULE_SCRIPT, ""), privacy, "")
await write(
	"index.html",
	built,
	page,
	`<script type="application/json" id="state">${HtmlServer.serializeState(page.state)}</script>`,
)
