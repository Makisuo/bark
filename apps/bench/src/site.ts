/**
 * The pages the benchmarks open: a local site, so what is measured does not depend on the network (a new
 * profile's start page still loads, and is closed before any measuring). Each page is an
 * article of a few thousand elements with a title and an icon, as a real page has; every fifth one keeps
 * an animation running and every third one's icon is inline (`data:`), which the shell serves at a
 * `bark-icon:` URL. Each tab is on a host of its own (`s<n>.localhost`), so it is its own site and gets a
 * renderer of its own, as tabs of different sites do.
 */
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import { createServer } from "node:http"
import { modFixture } from "./mod-fixture.ts"

const COLORS = ["#e5484d", "#3e63dd", "#30a46c", "#f76b15", "#8e4ec6", "#12a594", "#d6409f", "#ffc53d"]

const icon = (n: number) =>
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${COLORS[n % COLORS.length]}"/><text x="8" y="12" font-size="10" text-anchor="middle" fill="white">${n % 10}</text></svg>`

const paragraph = (n: number, index: number) =>
	`<p>Paragraph ${index} of page ${n}. ${"Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore. ".repeat(3)}<a href="#s${index}">A link</a> and <em>some</em> <strong>markup</strong>.</p>`

const page = (n: number) => {
	const favicon = n % 3 === 0 ? `data:image/svg+xml,${encodeURIComponent(icon(n))}` : `/icon/${n}.svg`
	const sections = Array.from(
		{ length: 40 },
		(_, index) =>
			`<section id="s${index}"><h2>Section ${index}</h2>${paragraph(n, index)}${paragraph(n, index + 1)}<ul>${Array.from({ length: 6 }, (__, item) => `<li>Item ${item}</li>`).join("")}</ul></section>`,
	).join("")
	const spinner =
		n % 5 === 0
			? `<div class="spinner"></div><style>.spinner{position:fixed;top:12px;right:12px;width:24px;height:24px;border-radius:50%;border:3px solid #ccc;border-top-color:#333;animation:spin 1s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}</style>`
			: ""
	return `<!doctype html><html><head><meta charset="utf-8"><title>Bench page ${n}</title><link rel="icon" href="${favicon}"><style>body{font:15px/1.5 system-ui;max-width:760px;margin:40px auto;padding:0 16px;color:#222;background:#fafafa}h1{color:${COLORS[n % COLORS.length]}}</style></head><body><h1>Bench page ${n}</h1>${spinner}<article>${sections}</article></body></html>`
}

const pageNumber = (raw: string | undefined) => {
	const n = Number.parseInt(raw ?? "", 10)
	return Number.isFinite(n) && n >= 0 ? n : 0
}

const routes = HttpRouter.use((router) =>
	Effect.all([
		router.add(
			"GET",
			"/mods/:n",
			HttpRouter.params.pipe(Effect.map(({ n }) => HttpServerResponse.html(modFixture(pageNumber(n))))),
		),
		router.add(
			"GET",
			"/page/:n",
			HttpRouter.params.pipe(Effect.map(({ n }) => HttpServerResponse.html(page(pageNumber(n))))),
		),
		router.add(
			"GET",
			"/icon/:file",
			HttpRouter.params.pipe(
				Effect.map(({ file }) =>
					HttpServerResponse.text(icon(pageNumber(file?.replace(/\.svg$/, ""))), {
						contentType: "image/svg+xml",
					}),
				),
			),
		),
	]),
)

export class TestSite extends Context.Service<TestSite>()("bench/TestSite", {
	make: Effect.gen(function* () {
		const port = yield* HttpServer.HttpServer.useSync(({ address }) =>
			address._tag === "UnixPathAddress" ? 0 : address.port,
		)
		return {
			modUrl: (run: number, matching: boolean) =>
				`http://${matching ? "mods" : "other"}.localhost:${port}/mods/${run}`,
			/** The URL of page `n`, on a site of its own. */
			url: (n: number) => `http://s${n}.localhost:${port}/page/${n}`,
		}
	}),
}) {
	static readonly layer = Layer.effect(TestSite, TestSite.make).pipe(
		Layer.merge(HttpRouter.serve(routes, { disableLogger: true })),
		Layer.provide(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })),
	)
}
