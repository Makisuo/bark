/**
 * The sites Bark is photographed on: a handful of made-up ones under `.example`, served from here so the
 * pictures depend on nobody's website and show nobody's brand. `main.ts` starts Bark with every `.example`
 * host resolved to this server, which tells the sites apart by the `Host` it is asked for.
 *
 * Each site has a title and an icon, as a real one has. Only the notes are ever on screen, so only they
 * are a page worth looking at: the rest say what they are and no more.
 */
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import { createServer } from "node:http"

interface Site {
	readonly title: string
	readonly color: string
}

const SITES = {
	"mail.example": { title: "Mail", color: "#ef6b4a" },
	"calendar.example": { title: "Calendar", color: "#3b82f6" },
	"files.example": { title: "Files", color: "#e8588f" },
	"songs.example": { title: "Songs", color: "#2fa86a" },
	"journal.example": { title: "Journal", color: "#8b5cf6" },
	"roadmap.example": { title: "Roadmap", color: "#17a2a2" },
	"code.example": { title: "Pull requests", color: "#64748b" },
	"notes.example": { title: "Lisbon in April", color: "#e9a23b" },
	"flights.example": { title: "Flights to Lisbon", color: "#3b82f6" },
	"stays.example": { title: "Rooms near Alfama", color: "#17a2a2" },
	"weather.example": { title: "Weather in April", color: "#f59e0b" },
	"accounts.example": { title: "Sign in", color: "#64748b" },
} satisfies Record<string, Site>

export type SiteHost = keyof typeof SITES

export const siteUrl = (host: SiteHost) => `http://${host}/`
export const siteIconUrl = (host: SiteHost) => `http://${host}/favicon.svg`
export const siteTitle = (host: SiteHost) => SITES[host].title

const isSiteHost = (host: string): host is SiteHost => host in SITES

/** A site's icon: its first letter on its colour. */
const icon = ({ title, color }: Site) =>
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/><text x="16" y="22.5" text-anchor="middle" font-family="-apple-system, Helvetica, sans-serif" font-weight="700" font-size="18" fill="#fff">${title.slice(0, 1)}</text></svg>`

const BASE = `*{box-sizing:border-box}html{color-scheme:light dark}body{margin:0;font:400 17px/1.5 system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased;color:light-dark(#1c1c1e,#f4efe9);background:light-dark(#fffdfb,#1d1a19)}main{max-width:720px;margin:0 auto;padding:72px 40px}h1{margin:8px 0 0;font:700 44px/1.05 ui-rounded,system-ui,sans-serif;letter-spacing:-.03em}.dim{color:light-dark(rgb(28 28 30/50%),rgb(244 239 233/50%))}.lead{margin:16px 0 0;font-size:18px;color:light-dark(rgb(28 28 30/68%),rgb(244 239 233/68%))}`

const document = (site: Site, style: string, body: string) =>
	`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${site.title}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><style>${BASE}${style}</style></head><body><main>${body}</main></body></html>`

/** The notes on screen: a trip being planned, which the agent's three tabs are looking things up for. */
const notes = (site: Site) =>
	document(
		site,
		`.photos{display:grid;grid-template-columns:1.5fr 1fr 1fr;gap:10px;height:176px;margin:32px 0 0}.photos i{border-radius:14px;background:linear-gradient(160deg,#ffb37d,#f98aa4 55%,#b3a1ff)}.photos i:nth-child(2){background:linear-gradient(200deg,#ffd071,#ff9d6c)}.photos i:nth-child(3){background:linear-gradient(140deg,#9fd3f5,#b3a1ff)}ul{margin:32px 0 0;padding:0;list-style:none;display:grid;gap:14px}li{display:flex;align-items:center;gap:12px}li::before{content:"";width:18px;height:18px;border-radius:6px;box-shadow:inset 0 0 0 1.5px light-dark(rgb(28 28 30/28%),rgb(244 239 233/32%))}`,
		`<div class="dim">Trips</div><h1>Lisbon in April</h1><p class="lead">Four days, two of us. A flight that lands before noon, and somewhere to stay within a walk of Alfama.</p><div class="photos"><i></i><i></i><i></i></div><ul><li>Flights that land before noon</li><li>A room near Alfama, under €180 a night</li><li>What to pack for the weather</li></ul>`,
	)

/** A sign-in form, whose password field is what an agent has to ask before typing into. */
const signIn = (site: Site) =>
	document(
		site,
		`form{display:grid;gap:12px;max-width:320px;margin:28px 0 0}input,button{font:inherit;padding:10px 12px;border-radius:10px;border:1px solid light-dark(rgb(28 28 30/20%),rgb(244 239 233/24%));background:transparent;color:inherit}`,
		`<h1>Sign in</h1><form><input type="email" aria-label="Email" autocomplete="off"><input type="password" aria-label="Password" autocomplete="off"><button type="button">Continue</button></form>`,
	)

const plain = (site: Site) => document(site, "", `<h1>${site.title}</h1>`)

const page = (host: SiteHost) => {
	const site = SITES[host]
	if (host === "notes.example") return notes(site)
	if (host === "accounts.example") return signIn(site)
	return plain(site)
}

/** The site a request is for, by the host it names. */
const requested = Effect.gen(function* () {
	const request = yield* HttpServerRequest.HttpServerRequest
	const host = (request.headers.host ?? "").split(":")[0] ?? ""
	return isSiteHost(host) ? host : undefined
})

const missing = HttpServerResponse.text("No such site", { status: 404 })

const routes = HttpRouter.use((router) =>
	Effect.all([
		router.add(
			"GET",
			"/",
			Effect.map(requested, (host) =>
				host === undefined ? missing : HttpServerResponse.html(page(host)),
			),
		),
		router.add(
			"GET",
			"/favicon.svg",
			Effect.map(requested, (host) =>
				host === undefined
					? missing
					: HttpServerResponse.text(icon(SITES[host]), { contentType: "image/svg+xml" }),
			),
		),
	]),
)

export class Sites extends Context.Service<Sites>()("shots/Sites", {
	make: Effect.gen(function* () {
		const port = yield* HttpServer.HttpServer.useSync(({ address }) =>
			address._tag === "UnixPathAddress" ? 0 : address.port,
		)
		return {
			/** The Chromium switch that sends every `.example` host here. */
			resolverRules: `--host-resolver-rules=MAP *.example 127.0.0.1:${port}`,
		}
	}),
}) {
	static readonly layer = Layer.effect(Sites, Sites.make).pipe(
		Layer.merge(HttpRouter.serve(routes, { disableLogger: true })),
		Layer.provide(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })),
	)
}
