import { readFileSync } from "node:fs"
import { createServer, type ServerResponse } from "node:http"
import { join } from "node:path"
import { TRIAL_SITE, TRIAL_TRACKER } from "../../blocking/content-blocking.ts"

/** A small file the check site sends to be kept, not shown, for the smoke tests to find in Downloads. */
export const CHECK_FILE = {
	path: "/download/bark-check.txt",
	name: "bark-check.txt",
	content: "Bark engine check download\n",
} as const

/** A page of the check site that asks who is there (HTTP Basic), for the smoke tests to sign in to. */
export const CHECK_SIGN_IN = {
	path: "/auth",
	realm: "Bark check",
	username: "bark",
	password: "rune",
	heading: "Signed in",
} as const

/**
 * A page of the check site for a link to open in another tab. Its title is its own, so the smoke tests
 * still find the check site's tab by name.
 */
export const CHECK_LINK = { path: "/opened", heading: "Opened by a link" } as const

/**
 * A page of the check site that answers late, so a tab going to it stays on its first navigation for a
 * while: what is checked there runs before any page of the site commits (`checkEarlyPopup`).
 */
export const CHECK_SLOW = { path: "/slow", heading: "Answered late", delay: 2500 } as const

/**
 * The check site's cookie pages, for the smoke test of the cookies both engines share (`checkCookieSync`):
 * `set` and `clear` a cookie by `name` (and `value`), `show` what cookies the request came with, and
 * `redirect` to `to`, as a server's sign-in sends a browser on.
 */
export const CHECK_COOKIES = {
	set: "/cookie/set",
	clear: "/cookie/clear",
	show: "/cookie/show",
	redirect: "/cookie/redirect",
} as const

/**
 * A player whose licence is refused, for the smoke test of a site whose Widevine fails
 * (`checkWidevineHandoff`): a page of the check site, without network or media file, that plays Clear Key,
 * which every Chromium has and the smoke run watches as Widevine (`BARK_WIDEVINE_KEY_SYSTEMS`). `play('good')`
 * answers the licence request with a working key, `play('bad')` with one the CDM refuses, as a streaming
 * service's licence server refuses a Chromium without Verified Media Path, `play('none')` never answers and
 * `play('close')` gives up as SoundCloud's player does; each says what happened. `engine()` says which engine
 * shows the page.
 */
export const CHECK_WIDEVINE = {
	path: "/widevine",
	heading: "Clear Key player",
	page: `<!doctype html><meta charset="utf-8"><title>Clear Key player</title><h1>Clear Key player</h1>
<video id="v" muted playsinline width="320"></video>
<script>
const v = document.getElementById("v")
const config = [{ initDataTypes: ["keyids"], videoCapabilities: [{ contentType: 'video/webm; codecs="vp8"' }] }]
const kid = "AAECAwQFBgcICQoLDA0ODw"
const licences = {
	good: JSON.stringify({ keys: [{ kty: "oct", kid, k: "EBESExQVFhcYGRobHB0eHw" }], type: "temporary" }),
	bad: "not a licence",
}
function play(answer) {
	return navigator.requestMediaKeySystemAccess("org.w3.clearkey", config)
		.then((access) => access.createMediaKeys())
		.then((keys) => v.setMediaKeys(keys).then(() => keys))
		.then((keys) => new Promise((done) => {
			const session = keys.createSession()
			session.addEventListener("message", () => {
				if (answer === "close") return v.setMediaKeys(null).then(() => session.close()).then(() => done("closed"))
				if (!(answer in licences)) return done("asked")
				session.update(new TextEncoder().encode(licences[answer])).then(() => done("licensed"), (error) => done("refused " + error.name))
			})
			session.generateRequest("keyids", new TextEncoder().encode(JSON.stringify({ kids: [kid] })))
				.catch((error) => done("no request " + error.name))
		}), (error) => "no keys " + error.name)
}
function engine() { return "userAgentData" in navigator ? "Chromium" : "WebKit" }
</script>`,
} as const

/** Where the check site takes a form's file (`checkFileUpload`), and answers with its name and content. */
export const CHECK_UPLOAD = "/upload"

/**
 * Where a page tells the check site something as it goes (`navigator.sendBeacon`, `checkLeavePage`): a
 * POST records its query, and a GET answers with every query recorded, a line each.
 */
export const CHECK_BEACON = "/beacon"

/** The name and content of the first file a multipart form carries, or nothing. */
const formFile = (body: string) => {
	const match = /filename="([^"]*)"\r\n(?:[^\r\n]+\r\n)*\r\n([\s\S]*?)\r\n--/.exec(body)
	return match ? `${match[1]}\n${match[2]}` : ""
}
/**
 * The check site's page for Bark's ad and tracker blocking (`checkContentBlocking`): it loads a script from
 * `tracker`, a host on the list a smoke run blocks (`TRIAL_TRACKER`), served by the check site itself, and
 * another through `redirect`, an address on its own site that sends it on to the tracker. Its Service
 * Worker (`worker`) fetches the tracker too, a request no page makes. Each says whether it loaded.
 */
export const CHECK_BLOCKING = {
	page: "/blocking",
	host: TRIAL_SITE,
	tracker: "/tracker.js",
	typed: "/ads/cbr.js",
	redirect: "/blocking-redirect.js",
	redirected: "/tracker-redirected.js",
	worker: "/blocking-worker.js",
	/** An address on the check site's own host that redirects the page to the blocking page's site. */
	hop: "/blocking-hop",
	heading: "Blocking",
} as const

/**
 * What the blocking page's elements and scripts came to, as it reports it in `window.barkPage` (JSON): what
 * the trial's rules (`TRIAL_RULES`) do with blocking on, and what the page does with it paused. `early` is
 * what its first script saw: an element a rule hides, and what a scriptlet left of an object it parsed.
 */
export const BLOCKING_PAGE_RESULTS = {
	On: {
		early: "hidden keep",
		ad: false,
		kept: true,
		everywhere: true,
		sponsored: false,
		news: true,
		next: false,
		inner: false,
		width: "7px",
		height: "6px",
		siteKept: true,
		root: "false,false",
		xpath: false,
		firefox: true,
		else: false,
		flag: false,
		parsed: "keep",
		other: false,
		keptTimer: true,
	},
	Paused: {
		early: "shown ad,keep",
		ad: true,
		kept: true,
		everywhere: true,
		sponsored: true,
		news: true,
		next: true,
		inner: true,
		width: "auto",
		height: "auto",
		siteKept: true,
		root: "true,true",
		xpath: true,
		firefox: true,
		else: true,
		flag: true,
		parsed: "ad,tracker,keep",
		other: true,
		keptTimer: true,
	},
} as const

const blockingPage = (
	tracker: string,
) => `<title>${CHECK_BLOCKING.heading}</title><i class="bark-ad"></i><script>
// Before any request the page makes: what was in place as its document started.
window.barkEarly = (getComputedStyle(document.querySelector("i.bark-ad")).display === "none" ? "hidden " : "shown ")
	+ Object.keys(JSON.parse('{"ad":1,"keep":3}')).join(",")
</script><h1>${CHECK_BLOCKING.heading}</h1>
<script>window.barkTracker="waiting";window.barkFlag={on:true}</script>
<script src="${tracker}" onerror="window.barkTracker='failed'"></script>
<script>window.barkTyped="waiting"</script>
<script src="${CHECK_BLOCKING.typed}" onerror="window.barkTyped='failed'"></script>
<script>window.barkRedirect="waiting"</script>
<script src="${CHECK_BLOCKING.redirect}" onerror="window.barkRedirect='failed'"></script>
<script>
window.barkWorker = "waiting"
if (!("serviceWorker" in navigator)) window.barkWorker = "none"
else navigator.serviceWorker.register("${CHECK_BLOCKING.worker}").then(() => navigator.serviceWorker.ready)
	.then((registration) => new Promise((done) => {
		const channel = new MessageChannel()
		channel.port1.onmessage = (event) => done(event.data)
		registration.active.postMessage("${tracker}", [channel.port2])
	}))
	.then((said) => { window.barkWorker = said }, (error) => { window.barkWorker = "none " + error.name })
</script>
<div class="bark-ad">ad</div><div class="bark-kept">kept</div><div class="bark-everywhere">everywhere</div>
<div class="bark-card" id="bark-sponsored">Sponsored</div><div class="bark-card" id="bark-news">News</div>
<div class="bark-next">next</div><div class="bark-later"><span class="bark-inner">inner</span></div>
<div class="bark-wide">wide</div><p id="bark-x">x</p><div class="bark-site-kept">kept on the site</div>
<div><span class="bark-up">up</span></div>
<div class="bark-firefox">firefox</div><div class="bark-else">else</div>
<script>
const parsed = JSON.parse('{"ad":1,"tracker":2,"keep":3}')
window.barkRoot = { a: true, b: true }
setTimeout(function other() { window.barkOther = true }, 0)
setTimeout(function keepTimer() { window.barkKeptTimer = true }, 0)
setTimeout(function keepChecking() {
	const shown = (selector) => getComputedStyle(document.querySelector(selector)).display !== "none"
	const style = document.querySelector(".bark-wide").style
	const wide = style.width
	const high = style.height
	window.barkPage = JSON.stringify({
		early: window.barkEarly, ad: shown("div.bark-ad"), kept: shown(".bark-kept"), everywhere: shown(".bark-everywhere"),
		sponsored: shown("#bark-sponsored"), news: shown("#bark-news"), next: shown(".bark-next"), inner: shown(".bark-inner"), width: wide === "" ? "auto" : wide,
		height: high === "" ? "auto" : high, siteKept: shown(".bark-site-kept"),
		root: window.barkRoot.a + "," + window.barkRoot.b,
		xpath: shown("#bark-x"), firefox: shown(".bark-firefox"), else: shown(".bark-else"),
		flag: window.barkFlag.on, parsed: Object.keys(parsed).join(","), other: window.barkOther === true,
		keptTimer: window.barkKeptTimer === true,
	})
}, 400)
</script>`

const html = (text: string) => text.replace(/[&<>"]/g, (each) => `&#${each.charCodeAt(0)};`)

/** Answers one of the cookie pages, or says it is none. */
const cookiePage = (url: URL, cookies: string, response: ServerResponse): boolean => {
	const name = url.searchParams.get("name") ?? ""
	const named = /^[A-Za-z0-9_]+$/.test(name)
	const page = (heading: string, headers: Readonly<Record<string, string>> = {}) => {
		response.writeHead(200, {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "no-store",
			...headers,
		})
		response.end(
			`<title>${heading}</title><script>window.sessionAtStart=sessionStorage.getItem("bark-tab")</script><h1>${heading}</h1><pre id="cookies">${html(cookies)}</pre>`,
		)
	}
	if (url.pathname === CHECK_COOKIES.show) page("Cookies")
	else if (url.pathname === CHECK_COOKIES.set && named) {
		const value = (url.searchParams.get("value") ?? "").replace(/[^A-Za-z0-9_-]/g, "")
		page("Cookie set", { "Set-Cookie": `${name}=${value}; Path=/; Max-Age=86400; SameSite=Lax` })
	} else if (url.pathname === CHECK_COOKIES.clear && named)
		page("Cookie cleared", { "Set-Cookie": `${name}=; Path=/; Max-Age=0; SameSite=Lax` })
	else if (url.pathname === CHECK_COOKIES.redirect) {
		const to = url.searchParams.get("to") ?? ""
		// Only to the check site's own loopback hosts.
		if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(to)) return false
		response.writeHead(302, { Location: to, "Cache-Control": "no-store" })
		response.end()
	} else return false
	return true
}

// Both hosts visit the same loopback origin. Keep the page self-contained so a packaged
// preview can run outside the checkout, with no server left after the trial exits.
export const serveCheck = (smoke: boolean) => {
	const page = readFileSync(join(import.meta.dirname, "check.html"))
	const beacons: Array<string> = []
	const server = createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://check/")
		if (url.pathname === CHECK_UPLOAD && request.method === "POST") {
			const chunks: Array<Buffer> = []
			request.on("data", (chunk: Buffer) => chunks.push(chunk))
			request.on("end", () => {
				response.writeHead(200, {
					"Content-Type": "text/plain; charset=utf-8",
					"Cache-Control": "no-store",
				})
				response.end(formFile(Buffer.concat(chunks).toString("utf8")))
			})
			return
		}
		if (url.pathname === CHECK_BEACON) {
			if (request.method === "POST") beacons.push(url.search.slice(1))
			response.writeHead(200, {
				"Content-Type": "text/plain; charset=utf-8",
				"Cache-Control": "no-store",
			})
			response.end(request.method === "POST" ? "" : beacons.join("\n"))
			return
		}
		if (
			request.url?.startsWith("/cookie/") &&
			cookiePage(new URL(request.url, "http://check/"), request.headers.cookie ?? "", response)
		)
			return
		if (request.url === CHECK_FILE.path) {
			response.writeHead(200, {
				"Content-Type": "text/plain; charset=utf-8",
				"Content-Length": Buffer.byteLength(CHECK_FILE.content),
				"Content-Disposition": `attachment; filename="${CHECK_FILE.name}"`,
				"Cache-Control": "no-store",
			})
			response.end(CHECK_FILE.content)
			return
		}
		if (request.url === CHECK_SIGN_IN.path) {
			const { username, password, realm, heading } = CHECK_SIGN_IN
			const known = "Basic " + Buffer.from(username + ":" + password).toString("base64")
			if (request.headers.authorization !== known) {
				response.writeHead(401, {
					"WWW-Authenticate": `Basic realm="${realm}"`,
					"Content-Type": "text/html; charset=utf-8",
					"Cache-Control": "no-store",
				})
				response.end("<h1>Not signed in</h1>")
				return
			}
			response.writeHead(200, {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
			})
			response.end(`<title>${heading}</title><h1>${heading}</h1>`)
			return
		}
		if (request.url === CHECK_WIDEVINE.path) {
			response.writeHead(200, {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
			})
			response.end(CHECK_WIDEVINE.page)
			return
		}
		const port = (request.socket.localPort ?? 0).toString()
		if (request.url === CHECK_BLOCKING.page) {
			response.writeHead(200, {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
			})
			response.end(blockingPage(`http://${TRIAL_TRACKER}:${port}${CHECK_BLOCKING.tracker}`))
			return
		}
		if (request.url === CHECK_BLOCKING.typed) {
			response.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" })
			response.end('window.barkTyped="loaded"')
			return
		}
		if (request.url === CHECK_BLOCKING.tracker) {
			response.writeHead(200, {
				"Content-Type": "text/javascript",
				"Cache-Control": "no-store",
				"Access-Control-Allow-Origin": "*",
			})
			response.end(`window.barkTracker="loaded"`)
			return
		}
		if (request.url === CHECK_BLOCKING.hop) {
			response.writeHead(302, {
				Location: `http://${CHECK_BLOCKING.host}:${port}${CHECK_BLOCKING.page}`,
				"Cache-Control": "no-store",
			})
			response.end()
			return
		}
		if (request.url === CHECK_BLOCKING.redirect) {
			response.writeHead(302, {
				Location: `http://${TRIAL_TRACKER}:${port}${CHECK_BLOCKING.redirected}`,
				"Cache-Control": "no-store",
			})
			response.end()
			return
		}
		if (request.url === CHECK_BLOCKING.redirected) {
			response.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" })
			response.end(`window.barkRedirect="loaded"`)
			return
		}
		if (request.url === CHECK_BLOCKING.worker) {
			response.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" })
			// Asked for an address, it says whether a fetch of it came back.
			response.end(`self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))
self.addEventListener("message", (event) => {
	fetch(event.data, { cache: "no-store" }).then(
		() => event.ports[0].postMessage("loaded"),
		() => event.ports[0].postMessage("failed"),
	)
})`)
			return
		}
		if (request.url === CHECK_LINK.path) {
			response.writeHead(200, {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
			})
			response.end(`<title>${CHECK_LINK.heading}</title><h1>${CHECK_LINK.heading}</h1>`)
			return
		}
		if (request.url === CHECK_SLOW.path) {
			setTimeout(() => {
				response.writeHead(200, {
					"Content-Type": "text/html; charset=utf-8",
					"Cache-Control": "no-store",
				})
				response.end(`<title>${CHECK_SLOW.heading}</title><h1>${CHECK_SLOW.heading}</h1>`)
			}, CHECK_SLOW.delay)
			return
		}
		if (request.url !== "/" && request.url !== "/test?one=1") {
			response.writeHead(404).end()
			return
		}
		response.writeHead(200, {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "no-store",
			"Referrer-Policy": "no-referrer",
		})
		response.end(page)
	})
	return new Promise<string>((resolve, reject) => {
		server.once("error", reject)
		server.listen(0, "127.0.0.1", () => {
			const address = server.address()
			if (!address || typeof address === "string") {
				server.close()
				return reject(new Error("No local engine check address"))
			}
			server.unref()
			const url = "http://127.0.0.1:" + address.port + "/"
			console.log("Engine check", url)
			resolve(smoke ? url + "test?one=1#fragment" : url)
		})
	})
}
