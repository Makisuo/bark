/**
 * The page the screenshot benchmark pictures: a responsive landing page served locally, so what is
 * measured does not depend on the network. It lays out differently at each breakpoint (one, two and
 * three columns, a nav that folds into a menu button), draws its pictures as inline SVG at the device's
 * pixel ratio, and is a few screens tall, so a full-page picture has something to cut.
 */
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import { createServer } from "node:http"

const HUES = [12, 205, 145, 270, 35, 330]

const art = (n: number) => {
	const hue = HUES[n % HUES.length] ?? 0
	return `<svg viewBox="0 0 320 200" role="img" aria-label="Illustration ${n}"><defs><linearGradient id="g${n}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 80% 62%)"/><stop offset="1" stop-color="hsl(${hue + 40} 70% 42%)"/></linearGradient></defs><rect width="320" height="200" rx="14" fill="url(#g${n})"/>${Array.from({ length: 7 }, (_, i) => `<circle cx="${40 + i * 40}" cy="${100 + Math.sin(i + n) * 50}" r="${10 + ((i * 7 + n) % 18)}" fill="white" fill-opacity="${0.15 + (i % 3) * 0.12}"/>`).join("")}<path d="M0 160 Q80 ${120 + n * 3} 160 160 T320 150 V200 H0Z" fill="white" fill-opacity=".25"/></svg>`
}

const card = (n: number) =>
	`<article class="card">${art(n)}<h3>Feature ${n + 1}</h3><p>Responsive layouts, crisp type at any pixel ratio and gradients that show banding when a picture is compressed too hard.</p><a href="#">Learn more →</a></article>`

export const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Responsive bench</title><style>
*{box-sizing:border-box}body{margin:0;font:16px/1.55 -apple-system,system-ui,sans-serif;color:#1c1c1f;background:#fbfaf7}
header{position:sticky;top:0;display:flex;align-items:center;justify-content:space-between;padding:14px 24px;background:#fbfaf7e6;backdrop-filter:blur(8px);border-bottom:1px solid #0001;z-index:2}
.logo{font-weight:700;font-size:20px;letter-spacing:-.02em}nav{display:flex;gap:22px}nav a{color:inherit;text-decoration:none}.menu{display:none;border:1px solid #0003;border-radius:8px;padding:6px 10px;background:none;font:inherit}
.hero{display:grid;grid-template-columns:1.1fr .9fr;gap:48px;align-items:center;max-width:1200px;margin:0 auto;padding:72px 24px}
.hero h1{font-size:clamp(34px,5vw,64px);line-height:1.04;letter-spacing:-.035em;margin:0 0 18px}.hero p{font-size:19px;color:#55555c;margin:0 0 26px}
.cta{display:inline-block;padding:13px 22px;border-radius:999px;background:#1c1c1f;color:#fff;text-decoration:none;font-weight:600}
.hero svg{width:100%;height:auto;box-shadow:0 30px 60px -30px #0006;border-radius:14px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;max-width:1200px;margin:0 auto;padding:24px}
.card{background:#fff;border:1px solid #0000000f;border-radius:16px;padding:16px;box-shadow:0 1px 2px #0000000d}.card svg{width:100%;height:auto;display:block}.card h3{margin:14px 0 6px}.card p{margin:0 0 10px;color:#55555c;font-size:15px}.card a{color:#3451d1;font-weight:600;text-decoration:none}
.quote{max-width:820px;margin:64px auto;padding:0 24px;font-size:26px;line-height:1.35;letter-spacing:-.01em;text-align:center}
table{width:100%;border-collapse:collapse;font-size:15px}td,th{padding:10px;border-bottom:1px solid #0001;text-align:left}.pricing{max-width:1000px;margin:0 auto 64px;padding:0 24px}
footer{padding:48px 24px;background:#1c1c1f;color:#c9c9cf;display:grid;grid-template-columns:repeat(4,1fr);gap:24px}
@media (max-width:1100px){.grid{grid-template-columns:repeat(2,1fr)}footer{grid-template-columns:repeat(2,1fr)}}
@media (max-width:700px){nav{display:none}.menu{display:block}.hero{grid-template-columns:1fr;padding:40px 20px;gap:28px}.grid{grid-template-columns:1fr;padding:16px}.quote{font-size:21px}footer{grid-template-columns:1fr}}
</style></head><body>
<header><div class="logo">Bench◆</div><nav><a href="#">Product</a><a href="#">Pricing</a><a href="#">Docs</a><a href="#">Blog</a></nav><button class="menu">Menu</button></header>
<section class="hero"><div><h1>One page, every screen, pixel-perfect.</h1><p>A layout that changes at each breakpoint, so each device's picture is different.</p><a class="cta" href="#">Get started</a></div>${art(99)}</section>
<section class="grid">${Array.from({ length: 9 }, (_, n) => card(n)).join("")}</section>
<p class="quote">“The quick brown fox jumps over the lazy dog — small text and thin lines show whether a picture is sharp.”</p>
<section class="pricing"><table><tr><th>Plan</th><th>Seats</th><th>Price</th></tr>${Array.from({ length: 8 }, (_, n) => `<tr><td>Plan ${n + 1}</td><td>${(n + 1) * 5}</td><td>$${(n + 1) * 12}/mo</td></tr>`).join("")}</table></section>
<footer>${Array.from({ length: 4 }, (_, n) => `<div><strong>Column ${n + 1}</strong><p>About · Careers · Press · Contact</p></div>`).join("")}</footer>
</body></html>`

export class ShotsSite extends Context.Service<ShotsSite>()("bench/ShotsSite", {
	make: Effect.gen(function* () {
		const port = yield* HttpServer.HttpServer.useSync(({ address }) =>
			address._tag === "UnixPathAddress" ? 0 : address.port,
		)
		return { url: `http://127.0.0.1:${port}/` }
	}),
}) {
	static readonly layer = Layer.effect(ShotsSite, ShotsSite.make).pipe(
		Layer.merge(
			HttpRouter.serve(
				HttpRouter.use((router) =>
					router.add("GET", "/", Effect.succeed(HttpServerResponse.html(PAGE))),
				),
				{ disableLogger: true },
			),
		),
		Layer.provide(NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })),
	)
}
