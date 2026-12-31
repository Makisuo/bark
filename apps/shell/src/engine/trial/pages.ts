import { inflateSync } from "node:zlib"
import { Clock, type Duration, Effect, Fiber, Option, Schedule } from "effect"
import { Engine, forEachEvent, type Page, PageEvent } from "@bark/engine"
import {
	type AddressBarPlace,
	CONTENT_INSET,
	type Rect,
	runnableExtensions,
	ShellCommand,
	type TabId,
} from "@bark/protocol"
import { Browser } from "../../browser.ts"
import { headless } from "../../env.ts"
import { clickExtensionButton } from "../../extension-button.ts"
import { POPUP_GAP } from "../../extension-popup.ts"
import {
	PANEL_CHECK_EXTENSION,
	panelBadge,
	POPUP_CHECK_EXTENSION,
	POPUP_CHECK_SIZE,
} from "./extension-fixture.ts"
import {
	BLOCKING_PAGE_RESULTS,
	CHECK_BLOCKING,
	CHECK_COOKIES,
	CHECK_LINK,
	CHECK_SIGN_IN,
	CHECK_SLOW,
	CHECK_UPLOAD,
	CHECK_WIDEVINE,
} from "./check.ts"
import { cookiesShownAt } from "./cookie-page.ts"
import { SMOKE_SIGN_IN } from "./electron-fixture.ts"

/**
 * A press on a page of the smoke window, delivered by AppKit as a person's is, at a point from the
 * page's top left. What a script dispatches carries no modifier keys and lets a page play nothing.
 */
export type PageClick = (
	page: Page,
	x: number,
	y: number,
	keys?: {
		readonly command?: boolean
		readonly shift?: boolean
		readonly option?: boolean
		readonly right?: boolean
	},
) => void

/**
 * The pointer moving over a Chromium page of the smoke window to a point from the page's top left, handed
 * to the page's views as AppKit hands a person's (`testMove`). It needs no window on screen.
 */
export type PageMove = (page: Page, x: number, y: number) => void

/** Where the checks put what they press: the page's top left corner, over everything else in it. */
const TARGET = "position:fixed;left:0;top:0;width:160px;height:80px;z-index:2147483647;background:#000"

/**
 * A page's script for a media element of `tag` with the id `id`, in the page, that loops two seconds of
 * silence with its sound on: what plays without being heard by whoever runs the checks.
 */
const silence = (tag: "audio" | "video", id: string) =>
	`(()=>{const rate=8000,n=rate*2,b=new DataView(new ArrayBuffer(44+n));const w=(o,t)=>[...t].forEach((c,i)=>b.setUint8(o+i,c.charCodeAt(0)));w(0,"RIFF");b.setUint32(4,36+n,true);w(8,"WAVEfmt ");b.setUint32(16,16,true);b.setUint16(20,1,true);b.setUint16(22,1,true);b.setUint32(24,rate,true);b.setUint32(28,rate,true);b.setUint16(32,1,true);b.setUint16(34,8,true);w(36,"data");b.setUint32(40,n,true);for(let i=0;i<n;i++)b.setUint8(44+i,128);const v=document.createElement(${JSON.stringify(tag)});v.id=${JSON.stringify(id)};v.loop=true;v.src=URL.createObjectURL(new Blob([b.buffer],{type:"audio/wav"}));document.body.appendChild(v);return v})()`

/**
 * The Electron Bark's sign-in, brought over as the run started (`electron-fixture.ts`): the check site's
 * `page` is sent its cookie, decrypted and set in the engine's own cookies.
 */
export const checkElectronSignIns = Effect.fn("Trial.checkElectronSignIns")(function* (page: Page) {
	const cookie = `${SMOKE_SIGN_IN.name}=${SMOKE_SIGN_IN.value}`
	yield* page.run(`document.cookie.split("; ").includes(${JSON.stringify(cookie)})`).pipe(
		Effect.repeat({ schedule: Schedule.spaced(100), until: (sent) => sent === true }),
		Effect.timeout("15 seconds"),
		Effect.tapError(() =>
			Effect.sync(() => console.error("Timed out waiting for the Electron Bark's sign-in")),
		),
	)
	console.log("The Electron Bark's sign-in was decrypted and set, and the page was sent it")
})

/**
 * The cookies both engines share through the profile's cookie store (`cookie-sync.ts`), with both in the
 * window: `page` is the check site's tab, in Chromium, on 127.0.0.1. Its other host, `localhost`, is set to
 * open in WebKit. Each check reads what the check site's server was sent (`CHECK_COOKIES.show`), so a
 * cookie counts only if it went out with the request.
 *
 * - A sign-in a Chromium page's script makes (which Chromium says nothing of) is in a WebKit tab's request
 *   after the tab goes to the site from another, through a server's redirect: WebKit's navigation waited
 *   for the store.
 * - A sign-in a server makes in WebKit reaches Chromium's page.
 * - A sign-out in WebKit signs Chromium out, and one in Chromium signs WebKit out, and nothing signs
 *   either back in.
 */
export const checkCookieSync = Effect.fn("Trial.checkCookieSync")(function* (page: Page) {
	const browser = yield* Browser
	const home = browser.activeTabId()
	const site = new URL(page.url())
	const chromiumSite = `http://127.0.0.1:${site.port}`
	const webKitSite = `http://localhost:${site.port}`
	const until = <A>(what: string, read: Effect.Effect<A, unknown>, ready: (value: A) => boolean) =>
		read.pipe(
			Effect.repeat({ schedule: Schedule.spaced(100), until: ready }),
			Effect.timeout("10 seconds"),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
		)
	/** What the server was sent for the page at `url`, once it is there and loaded. */
	const sentIn = (on: Page, url: string) =>
		until(`the page ${url}`, cookiesShownAt(on, url), (cookies) => cookies !== null)
	/** Sends the page to `url`: what the server was sent for it. */
	const visit = (on: Page, url: string) =>
		Effect.suspend(() => {
			on.load(url)
			return sentIn(on, url)
		})
	const has = (cookies: unknown, cookie: string) =>
		typeof cookies === "string" && cookies.split("; ").includes(cookie)

	// A tab on the WebKit host, moved to WebKit by its site's rule, as a person toggles it.
	const tab = browser.openTab(`${webKitSite}${CHECK_COOKIES.show}`, true, "Today")
	yield* until(
		"the cookie tab",
		Effect.sync(() => browser.contentsOf(tab)?.url()),
		(url) => url === `${webKitSite}${CHECK_COOKIES.show}`,
	)
	const source = browser.contentsOf(tab)
	if (!source) return yield* Effect.die("Missing source tab")
	yield* sentIn(source, `${webKitSite}${CHECK_COOKIES.show}`)
	yield* source.run(
		'localStorage.setItem("bark-switch","carried"); sessionStorage.setItem("bark-tab","one"); true',
	)
	yield* source.run(
		`new Promise((resolve, reject) => {
            const request = indexedDB.open("bark-inventory", 1)
            request.onsuccess = () => { request.result.close(); resolve(true) }
            request.onerror = () => reject(request.error)
        })`,
		"await",
	)
	yield* browser.session().websiteStorage.refresh
	browser.runUserAction("ToggleSiteEngine", "Ui")
	yield* until(
		"the cookie tab to open in WebKit",
		Effect.sync(() => browser.state().engineTrial),
		(trial) => trial?.current === "WebKit" && trial.siteEngine === "WebKit",
	)
	const webKit = browser.contentsOf(tab)
	if (webKit === undefined) return yield* Effect.die("The WebKit tab has no page")
	yield* sentIn(webKit, `${webKitSite}${CHECK_COOKIES.show}`)

	yield* until(
		"local storage after an engine switch",
		webKit.run('localStorage.getItem("bark-switch")'),
		(value) => value === "carried",
	)
	if ((yield* webKit.run("window.sessionAtStart")) !== "one")
		return yield* Effect.die("WebKit startup missed the tab's session storage")
	console.log("The tab carried local storage and restored session storage before WebKit page scripts")
	yield* until(
		"Bark to observe site storage",
		Effect.sync(() => browser.session().websiteStorage.inventory(webKitSite)),
		(rows) =>
			rows.some(
				(row) =>
					row.engine === "Chromium" &&
					row.kinds.includes("LocalStorage") &&
					row.kinds.includes("IndexedDB"),
			),
	)
	// Signed in by the Chromium page's script, and at once the WebKit tab goes there through a redirect.
	yield* page.run(`document.cookie="bark_chromium=signed_in; path=/; max-age=86400"; true`)
	const onward = `${chromiumSite}${CHECK_COOKIES.show}`
	webKit.load(`${webKitSite}${CHECK_COOKIES.redirect}?to=${encodeURIComponent(onward)}`)
	const carried = yield* sentIn(webKit, onward)
	if ((yield* webKit.run("window.sessionAtStart")) !== null)
		return yield* Effect.die("Session storage crossed origins")
	if ((yield* webKit.run('localStorage.getItem("bark-switch")')) !== null)
		return yield* Effect.die("Local storage crossed origins")
	if (!has(carried, "bark_chromium=signed_in"))
		return yield* Effect.die("WebKit went to the site without Chromium's sign-in: " + String(carried))
	if (browser.state().engineTrial?.current !== "WebKit")
		return yield* Effect.die("The cookie tab left WebKit")
	console.log("A Chromium sign-in went with a WebKit tab's request, across hosts and a redirect")

	// Signed in by the server, in WebKit: Chromium's page has it.
	yield* visit(webKit, `${chromiumSite}${CHECK_COOKIES.set}?name=bark_webkit&value=signed_in`)
	yield* until("WebKit's sign-in in Chromium", page.run("document.cookie"), (cookies) =>
		has(cookies, "bark_webkit=signed_in"),
	)
	console.log("A WebKit sign-in reached Chromium")

	// Signed out in WebKit: Chromium is too, and WebKit is not signed back in.
	yield* visit(webKit, `${chromiumSite}${CHECK_COOKIES.clear}?name=bark_chromium`)
	yield* until(
		"WebKit's sign-out in Chromium",
		page.run("document.cookie"),
		(cookies) => typeof cookies === "string" && !cookies.includes("bark_chromium="),
	)
	const afterOut = yield* visit(webKit, `${chromiumSite}${CHECK_COOKIES.show}?again=1`)
	if (typeof afterOut !== "string" || afterOut.includes("bark_chromium="))
		return yield* Effect.die("WebKit was signed back in: " + String(afterOut))

	// Signed out in Chromium, by the server: WebKit's next request is without it.
	const chromiumTab = browser.openTab(
		`${chromiumSite}${CHECK_COOKIES.clear}?name=bark_webkit`,
		true,
		"Today",
	)
	const chromium = browser.contentsOf(chromiumTab)
	if (chromium === undefined) return yield* Effect.die("The Chromium tab has no page")
	yield* sentIn(chromium, `${chromiumSite}${CHECK_COOKIES.clear}?name=bark_webkit`)
	browser.run(ShellCommand.cases.CloseTab.make({ id: chromiumTab }))
	browser.run(ShellCommand.cases.SelectTab.make({ id: tab }))
	yield* until(
		"Chromium's sign-out in WebKit",
		Effect.suspend(() => visit(webKit, `${chromiumSite}${CHECK_COOKIES.show}?at=${Date.now()}`)),
		(cookies) => typeof cookies === "string" && !cookies.includes("bark_webkit="),
	)
	// The window as it was: the WebKit host's rule back to Chromium, from its own page, which takes its tab
	// back there, the tab closed, and the check site in front, with nothing over it.
	yield* visit(webKit, `${webKitSite}${CHECK_COOKIES.show}`)
	yield* until(
		"the cookie tab in front",
		Effect.sync(() => browser.activeTabId()),
		(id) => id === tab,
	)
	yield* webKit.run('sessionStorage.setItem("bark-tab","two"); true')
	browser.runUserAction("ToggleSiteEngine", "Ui")
	yield* until(
		"the cookie tab back in Chromium",
		Effect.sync(() => browser.state().engineTrial),
		(trial) => trial?.current === "Chromium" && trial.siteEngine === "Chromium",
	)
	const returned = browser.contentsOf(tab)
	if (!returned) return yield* Effect.die("The returning tab lost its page")
	yield* sentIn(returned, `${webKitSite}${CHECK_COOKIES.show}`)
	if ((yield* returned.run("window.sessionAtStart")) !== "two")
		return yield* Effect.die("Chromium startup missed the tab's session storage")
	yield* returned.run('sessionStorage.removeItem("bark-tab"); true')
	yield* visit(returned, `${webKitSite}${CHECK_COOKIES.show}?fresh=1`)
	if ((yield* returned.run("window.sessionAtStart")) !== null)
		return yield* Effect.die("A second navigation replayed session storage")
	console.log("Chromium restored session storage once, before page scripts")
	browser.run(ShellCommand.cases.CloseTab.make({ id: tab }))
	if (home !== null) browser.run(ShellCommand.cases.SelectTab.make({ id: home }))
	yield* until(
		"the check site in front",
		Effect.sync(() => {
			const state = browser.state()
			// A Chromium page closes once it has had its say (`beforeunload`): its tab goes a moment later.
			const gone = !state.tabs.some((each) => each.id === tab || each.id === chromiumTab)
			return gone && browser.activeTabId() === home && state.overlay === null && state.toast === null
		}),
		Boolean,
	)
	console.log("A sign-out in either engine signed the other out, and nothing signed it back in")
})

/** How long the first launch may take to fetch Widevine's CDM, a few megabytes, from Google. */
const WIDEVINE_DEADLINE = "30 seconds"

/**
 * Widevine in Chromium: its CDM, which Chromium's component updater fetches on a profile's first launch,
 * is ready, and a page of the check site (`address`) makes Widevine's MediaKeys, which loads it. The page
 * is a new tab's: one loaded before the CDM arrived may not know it. Offline, or where Google does not
 * answer, the CDM never comes, and that is said rather than failed.
 */
export const checkWidevine = Effect.fn("Trial.checkWidevine")(function* (address: string) {
	const engine = yield* Engine
	const browser = yield* Browser
	const state = () => engine.capabilities.widevine
	yield* Effect.sync(state).pipe(
		Effect.repeat({ schedule: Schedule.spaced(250), until: (now) => now !== "Pending" }),
		Effect.timeout(WIDEVINE_DEADLINE),
		Effect.ignore,
	)
	if (state() !== "Ready") return console.warn("Widevine was not checked: its CDM is", state())
	const front = browser.activeTabId()
	const tab = browser.openTab(address, true, "Today")
	const page = browser.contentsOf(tab)
	if (!page) return yield* Effect.die("The tab to check Widevine in has no page")
	yield* Effect.sync(() => page.url() === address && !page.isLoading()).pipe(
		Effect.repeat({ schedule: Schedule.spaced(50), until: Boolean }),
		Effect.timeout("10 seconds"),
	)
	// VP9 in MP4, as streaming sites send it to Chromium: CEF's builds have no H.264 or AAC
	// (`docs/rune-chromium.md`), so a configuration of those is refused whatever the CDM.
	const made = yield* page.run(
		`navigator.requestMediaKeySystemAccess("com.widevine.alpha",[{initDataTypes:["cenc"],videoCapabilities:[{contentType:'video/mp4; codecs="vp09.00.10.08"',robustness:"SW_SECURE_DECODE"}]}]).then(access=>access.createMediaKeys().then(()=>access.keySystem)).catch(error=>String(error))`,
		true,
	)
	browser.run(ShellCommand.cases.CloseTab.make({ id: tab }))
	if (front !== null) browser.run(ShellCommand.cases.SelectTab.make({ id: front }))
	if (made !== "com.widevine.alpha") return yield* Effect.die("Widevine made no MediaKeys: " + String(made))
	console.log("Widevine's CDM was installed and made MediaKeys in a Chromium page")
})

/**
 * A passkey sign-in in Chromium opens Chrome's web-modal passkey dialog in Bark's window without crashing
 * Chromium, and dismisses cleanly when the page aborts it: a page of the check site (`address`) at `localhost`,
 * a secure origin WebAuthn takes as its relying party, asks for a passkey on this Mac or, when visible, a phone (as
 * Google's "Complete sign-in using your passkey" does), aborts the request after 500 ms, and gets `AbortError`
 * (or `NotAllowedError` if the host has no authenticator) with Chromium still alive. The tab is closed after.
 */
// promise: crash-chromium-passkey-dialog
export const checkPasskeys = Effect.fn("Trial.checkPasskeys")(function* (address: string) {
	const browser = yield* Browser
	const url = address.replace("//127.0.0.1:", "//localhost:")
	const front = browser.activeTabId()
	const tab = browser.openTab(url, true, "Today")
	const page = browser.contentsOf(tab)
	if (!page) return yield* Effect.die("The tab to check passkeys in has no page")
	yield* Effect.sync(() => page.url() === url && !page.isLoading()).pipe(
		Effect.repeat({ schedule: Schedule.spaced(50), until: Boolean }),
		Effect.timeout("10 seconds"),
	)
	// Hybrid discovery can leave a Chromium worker waiting on the macOS Bluetooth prompt
	// after the page aborts. A headless run has nobody to answer it, even at shutdown.
	const transports = headless ? ["internal"] : ["internal", "hybrid"]
	const id = "new Uint8Array(16)"
	const said = yield* page
		.run(
			`(async()=>{const t=performance.now();const c=new AbortController();setTimeout(()=>c.abort(),500);try{await navigator.credentials.get({signal:c.signal,publicKey:{challenge:${id},rpId:"localhost",allowCredentials:[{type:"public-key",id:${id},transports:${JSON.stringify(transports)}}],userVerification:"required",timeout:60000}});return "signed in"}catch(error){return error.name+" after "+Math.round(performance.now()-t)+" ms"}})()`,
			true,
		)
		.pipe(
			Effect.timeoutOrElse({
				duration: "5 seconds",
				orElse: () => Effect.succeed("no answer in 5 seconds"),
			}),
		)
	browser.run(ShellCommand.cases.CloseTab.make({ id: tab }))
	if (front !== null) browser.run(ShellCommand.cases.SelectTab.make({ id: front }))
	if (typeof said !== "string" || (!said.startsWith("AbortError ") && !said.startsWith("NotAllowedError ")))
		return yield* Effect.die("A passkey sign-in in Chromium said " + String(said))
	console.log("A passkey sign-in in Chromium settled without crashing:", said)
})

/** What a page calls to be given a device. Bluetooth is left out: macOS may ask the person about it first. */
const DEVICE_REQUESTS = {
	USB: "navigator.usb.requestDevice({filters:[]})",
	Serial: "navigator.serial.requestPort()",
	HID: "navigator.hid.requestDevice({filters:[]})",
}

/**
 * A page that asks for a USB, serial or HID device in Chromium, as a click would, is refused. Chrome's
 * chooser, which hangs from Chrome's own window, took the browser down.
 */
export const checkDevices = Effect.fn("Trial.checkDevices")(function* (address: string) {
	const browser = yield* Browser
	const url = address.replace("//127.0.0.1:", "//localhost:")
	const front = browser.activeTabId()
	const tab = browser.openTab(url, true, "Today")
	const page = browser.contentsOf(tab)
	if (!page) return yield* Effect.die("The tab to ask for devices in has no page")
	yield* Effect.sync(() => page.url() === url && !page.isLoading()).pipe(
		Effect.repeat({ schedule: Schedule.spaced(50), until: Boolean }),
		Effect.timeout("10 seconds"),
	)
	for (const [name, request] of Object.entries(DEVICE_REQUESTS)) {
		const said = yield* page
			.run(`${request}.then((given)=>"given "+[given].flat().length,(error)=>error.name)`, true)
			.pipe(
				Effect.timeoutOrElse({
					duration: "5 seconds",
					orElse: () => Effect.succeed("no answer in 5 seconds"),
				}),
			)
		// HID answers a refusal with no devices, the others with the error for a chooser dismissed.
		if (said !== "NotFoundError" && said !== "given 0")
			return yield* Effect.die(`A page asking for a ${name} device got ${String(said)}`)
	}
	browser.run(ShellCommand.cases.CloseTab.make({ id: tab }))
	if (front !== null) browser.run(ShellCommand.cases.SelectTab.make({ id: front }))
	console.log("A page asking for a USB, serial or HID device was refused")
})

/**
 * A site whose Widevine fails is offered WebKit (`widevine-page.ts`), with both engines in the window: a tab
 * of the check site's player (`CHECK_WIDEVINE`), in Chromium, plays Clear Key, which the run watches as
 * Widevine. A player that gives up asks nothing; a refused licence asks, and moves nothing until answered.
 * Answered Always, the tab's page opens again in WebKit at its address, and the site is taken back to
 * Chromium with its engine's switch, as from Site Controls. The tabs are left as they were.
 */
export const checkWidevineHandoff = Effect.fn("Trial.checkWidevineHandoff")(function* (address: string) {
	const browser = yield* Browser
	const url = new URL(CHECK_WIDEVINE.path, address).href
	const front = browser.activeTabId()
	const tab = browser.openTab(url, true, "Today")
	const loaded = (engine: "Chromium" | "WebKit") =>
		Effect.sync(() => {
			const page = browser.contentsOf(tab)
			return page !== undefined &&
				page.url() === url &&
				!page.isLoading() &&
				browser.state().engineTrial?.current === engine
				? page
				: undefined
		}).pipe(
			Effect.repeat({ schedule: Schedule.spaced(50), until: (page) => page !== undefined }),
			Effect.timeout("15 seconds"),
			Effect.tapError(() =>
				Effect.sync(() => console.error(`The player's tab did not load in ${engine}`)),
			),
		)
	const inChromium = yield* loaded("Chromium")
	if (inChromium === undefined) return yield* Effect.die("The player's tab has no page")
	// Its first document has the media script.
	yield* inChromium.run(`typeof window[Symbol.for("bark.mediaScript")]`).pipe(
		Effect.repeat({ schedule: Schedule.spaced(50), until: (kind) => kind === "boolean" }),
		Effect.timeout("15 seconds"),
		Effect.tapError(() => Effect.sync(() => console.error("The player's page has no media script"))),
	)
	// A player that gives up before its licence comes back is no failure: nothing is asked.
	const closed = yield* inChromium.run(`play("close")`, "await")
	if (closed !== "closed") return yield* Effect.die("The player said " + String(closed) + " on giving up")
	const refused = yield* inChromium.run(`play("bad")`, "await")
	// Chromium tells of a response its module cannot read as a TypeError (`widevine-page.ts`).
	if (refused !== "refused TypeError")
		return yield* Effect.die("The player said " + String(refused) + " of a refused licence")
	// The refusal only asks: the page is still in Chromium until it is answered.
	const question = yield* Effect.sync(() => browser.state().enginePrompt).pipe(
		Effect.repeat({ schedule: Schedule.spaced(25), until: (asked) => asked !== undefined }),
		Effect.timeout("15 seconds"),
		Effect.tapError(() => Effect.sync(() => console.error("Opening the page in WebKit was not asked"))),
	)
	if (question === undefined) return yield* Effect.die("Nothing was asked")
	if (browser.state().engineTrial?.current !== "Chromium")
		return yield* Effect.die("The page moved before it was answered")
	browser.run(ShellCommand.cases.AnswerEnginePrompt.make({ id: question.id, answer: "Always" }))
	const inWebKit = yield* loaded("WebKit")
	if (inWebKit === undefined) return yield* Effect.die("The player's tab has no page in WebKit")
	const engine = yield* inWebKit.run("engine()")
	if (engine !== "WebKit") return yield* Effect.die("The moved page runs in " + String(engine))
	browser.runUserAction("ToggleSiteEngine", "Ui")
	yield* loaded("Chromium")
	browser.run(ShellCommand.cases.CloseTab.make({ id: tab }))
	if (front !== null) browser.run(ShellCommand.cases.SelectTab.make({ id: front }))
	console.log("A site whose Widevine failed in Chromium asked, opened in WebKit, and was taken back")
})

/**
 * What a page asks of the browser around it, on `page`, which shows the check site in the tab in front:
 * full screen, a counted search, its dialogs, signing in, a link for another app, going Back and Forward
 * by itself, its media told to the player and back-to-tab, whether it is heard, a link pressed with ⌘, with
 * ⇧⌘, with ⇧ (Peek, which a click the page says itself does not open) and with ⌥ (Split View), and, in
 * WebKit, Web Audio heard. The page and the tabs are left as they were.
 *
 * `click` is absent where the window is not on screen: nothing can be pressed there.
 */
export const checkPages = Effect.fn("Trial.checkPages")(function* (
	page: Page,
	click: PageClick | undefined,
	move: PageMove,
) {
	const browser = yield* Browser
	const address = page.url()
	// The check site names the engine it is shown in: the page must still be that page after each check.
	const heading = yield* page.run("document.querySelector('h1').textContent")

	// Chromium's views tell Chrome's browser of each move of the pointer over a page, which Bark's build
	// of Chromium answers for its own windows (`bark_browser_window.mm`): it once crashed on the first.
	if (heading === "Chromium") {
		for (const [x, y] of [
			[10, 10],
			[80, 40],
			[200, 120],
		] as const)
			move(page, x, y)
		yield* Effect.sleep(200)
		if ((yield* page.run("document.querySelector('h1').textContent")) !== heading)
			return yield* Effect.die("The page did not survive the pointer moving over it")
		console.log("The pointer moved over a Chromium page")
	}
	const tab = () => browser.state().tabs.find((each) => browser.contentsOf(each.id) === page)
	const home = tab()?.id
	const count = browser.state().tabs.length
	if (home === undefined || browser.activeTabId() !== home)
		return yield* Effect.die("The check site is not the tab in front")
	const until = (what: string, ready: () => boolean) =>
		Effect.sync(ready).pipe(
			Effect.repeat({ schedule: Schedule.spaced(30), until: Boolean }),
			Effect.timeout("10 seconds"),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
		)
	const inPage = (what: string, on: Page, code: string) =>
		on.run(code).pipe(
			Effect.repeat({ schedule: Schedule.spaced(40), until: (value) => value === true }),
			Effect.timeout("10 seconds"),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
		)
	const settled = until("the tabs to be as they were", () => {
		const state = browser.state()
		return state.tabs.length === count && browser.activeTabId() === home && state.overlay === null
	})
	const unmoved = Effect.gen(function* () {
		if (
			page.url() !== address ||
			(yield* page.run("document.querySelector('h1').textContent")) !== heading
		)
			return yield* Effect.die("The check site did not stay where it was: " + page.url())
	})

	// The same as a tab is resized otherwise: by the window, the sidebar and Split View. A picture is under way
	// each time the page goes to its new size and back, and it must have the size it takes with none.
	const resizedWhilePictured = Effect.fn("Trial.resizedWhilePictured")(function* (on: Page, id: TabId) {
		const size = on.run("innerWidth+'x'+innerHeight")
		const steady = (what: string, not?: unknown) =>
			Effect.all([size, Effect.delay(size, 250)]).pipe(
				Effect.repeat({ until: ([one, two]) => one === two && one !== not }),
				Effect.map(([one]) => one),
				Effect.timeout("10 seconds"),
				Effect.tapError(() =>
					Effect.sync(() => console.error("Timed out waiting for the page to settle at", what)),
				),
			)
		const check = Effect.fnUntraced(function* (what: string, change: () => void, back: () => void) {
			const rest = yield* steady(`its size before ${what}`)
			change()
			const changed = yield* steady(`its size after ${what}`, rest)
			back()
			yield* inPage(`${what} to go back`, on, `innerWidth+'x'+innerHeight==="${String(rest)}"`)
			for (const [go, want] of [
				[change, changed],
				[back, rest],
				[change, changed],
				[back, rest],
			] as const) {
				let going = true
				const pictures = yield* on
					.snapshot(320)
					.pipe(Effect.repeat({ until: () => !going }), Effect.forkChild)
				yield* on.snapshot(320)
				go()
				yield* Effect.sleep("400 millis")
				going = false
				yield* Fiber.join(pictures)
				yield* inPage(
					`the page to be ${String(want)} after ${what}`,
					on,
					`innerWidth+'x'+innerHeight==="${String(want)}"`,
				)
			}
		})
		const zoom = () => browser.window.toggleMaximized()
		yield* check("a window resize", zoom, zoom)
		const toggle = () => browser.runUserAction("ToggleSidebar", "Ui")
		yield* check("the sidebar's slide", toggle, toggle)
		const other = browser.openTab(address, false, "Today")
		browser.run(ShellCommand.cases.SplitWithTab.make({ id: other, side: "Right" }))
		yield* until("Split View beside the page", () =>
			browser.state().splits.some((each) => each.tabs.includes(id)),
		)
		const share = (sizes: ReadonlyArray<number>) => () => {
			const split = browser.state().splits.find((each) => each.tabs.includes(id))
			if (split) browser.run(ShellCommand.cases.ResizeSplit.make({ id: split.id, sizes }))
		}
		yield* check("Split View's divider", share([0.6, 0.4]), share([0.5, 0.5]))
		browser.run(ShellCommand.cases.CloseTab.make({ id: other }))
		console.log("A page pictured as the window, the sidebar and Split View resized it kept its new size")
	})

	// Every engine docks Developer Tools alongside the page in the same window. A separate
	// window or a panel covering the page would leave the viewport at its original width.
	if (!(heading === "Chromium" && process.env.BARK_CEF === "stock")) {
		// Use a disposable tab. WebKit keeps a closed frontend warm while its page lives.
		const id = browser.openTab(address, true, "Today")
		yield* until("the tab to inspect", () => {
			const fresh = browser.contentsOf(id)
			return browser.activeTabId() === id && fresh?.url() === address && !fresh.isLoading()
		})
		const inspected = browser.contentsOf(id)
		if (!inspected) return yield* Effect.die("The inspected tab went away")
		yield* inPage(
			"the inspected tab to be drawn",
			inspected,
			"innerWidth > 0 && !!document.querySelector('h1')",
		)
		const full = yield* inspected.run("innerWidth")
		if (typeof full !== "number") return yield* Effect.die("Missing page width")
		browser.runUserAction("OpenDevTools", "Ui")
		yield* inPage("Developer Tools beside the page", inspected, `innerWidth > 0 && innerWidth < ${full}`)
		yield* until("the tab to report its inspector", () => inspected.isDevToolsOpen())
		if (browser.activeTabId() !== id || inspected.url() !== address)
			return yield* Effect.die("Developer Tools replaced the inspected tab")
		if (click) {
			yield* inspected.run(
				`window.addEventListener("pointerdown", e => window.inspectedPress = e.isTrusted, {once:true})`,
			)
			// A renderer can still be changing size when the first event arrives.
			yield* Effect.sync(() => click(inspected, 16, 16)).pipe(
				Effect.andThen(inspected.run(`window.inspectedPress === true && innerWidth < ${full}`)),
				Effect.repeat({ schedule: Schedule.spaced(150), until: (felt) => felt === true }),
				Effect.timeout("10 seconds"),
			)
		}
		inspected.inspectElement(16, 16)
		yield* inPage(
			"Inspect Element to keep the panel open",
			inspected,
			`innerWidth > 0 && innerWidth < ${full}`,
		)
		// Pictures of the page, one after another, from before the panel closes until it has: Bark takes one of a
		// tab after each load. As one is done Chromium puts the page back at the size it had when asked, here the
		// narrow one. The second picture waits its turn, so one is likely under way as the panel closes: without
		// the page laid out again (`bark_chromium_picture`), 37 of 60 closes left it narrow. Every one must not.
		for (const closing of heading === "Chromium" ? [1, 2, 3, 4, 5] : [1]) {
			if (closing > 1) {
				browser.runUserAction("OpenDevTools", "Ui")
				yield* until("Developer Tools to open again", () => inspected.isDevToolsOpen())
				yield* inPage("Developer Tools beside the page again", inspected, `innerWidth < ${full}`)
			}
			const pictures = yield* inspected.snapshot(320).pipe(
				Effect.repeat({ until: () => !inspected.isDevToolsOpen() }),
				Effect.timeout("10 seconds"),
				Effect.tapError(() =>
					Effect.sync(() =>
						console.error("Timed out waiting for the tab to release its inspector"),
					),
				),
				Effect.forkChild,
			)
			yield* inspected.snapshot(320)
			browser.runUserAction("OpenDevTools", "Ui")
			yield* Fiber.join(pictures)
			yield* inPage("Developer Tools to close", inspected, `innerWidth === ${full}`)
		}
		if (heading === "Chromium") yield* resizedWhilePictured(inspected, id)
		browser.run(ShellCommand.cases.CloseTab.make({ id }))
		yield* settled
		yield* unmoved
		console.log("Developer Tools shared the page and gave it back its full width")
	}

	if ((yield* page.run("document.fullscreenEnabled")) !== true)
		return yield* Effect.die("A page may not show an element full screen")
	// Chromium leaves an element's full screen to the browser, which fills the window with the page
	// (`FullScreen`), and puts it back as it was. WebKit shows the element in a window of its own.
	// Chromium grants full screen only to a page whose window is in front, which another engine's run at
	// once (offscreen) may have taken: then it is not checked. Nor is it in a hidden window (CI's), which
	// macOS takes full screen only sometimes: the page is granted it, and the window may never fill.
	const hidden = process.env.BARK_WINDOW === "hidden"
	const width = heading === "Chromium" && !hidden ? yield* page.run("innerWidth") : undefined
	if (heading === "Chromium" && hidden)
		console.log("Chromium's full screen was not checked: the window is hidden")
	if (typeof width === "number") page.focus()
	const granted =
		typeof width === "number" &&
		(yield* page
			.run("document.documentElement.requestFullscreen().then(()=>true,(e)=>String(e))", true)
			.pipe(Effect.delay(100), Effect.repeat({ until: (said) => said === true, times: 20 }))) === true
	if (typeof width === "number" && !granted)
		console.log("Chromium did not grant full screen to a window not in front: it was not checked")
	else if (granted) {
		yield* inPage(
			"the page to fill the window",
			page,
			`!!document.fullscreenElement&&innerWidth>${width}`,
		)
		// As a person would, once the window is full screen: macOS lets no window out of full screen
		// while it is still going in.
		yield* until("the window to be full screen", () => browser.window.isFullScreen())
		yield* page.run("document.exitFullscreen().then(()=>true)", true)
		yield* inPage("the page to be put back", page, `!document.fullscreenElement&&innerWidth===${width}`)
		yield* settled
		console.log("Pages may show an element full screen, which filled the window and went back")
	} else console.log("Pages may show an element full screen")

	// Counted by the page's own text, which is not how the host counts.
	const expected = yield* page.run("(document.body.innerText.match(/engine/gi)||[]).length")
	if (typeof expected !== "number" || expected < 2)
		return yield* Effect.die("The check site has too little to search for: " + String(expected))
	const found = () => {
		const { overlay } = browser.state()
		return overlay?._tag === "Find" && overlay.searched ? overlay : undefined
	}
	const search = ShellCommand.cases.FindInPage.make({ text: "engine", forward: true })
	browser.runUserAction("FindInPage", "Ui")
	browser.run(search)
	yield* until("a search to be answered", () => (found()?.active ?? 0) > 0)
	const first = found()
	if (first?.matches !== expected || first.uncounted === true)
		return yield* Effect.die("Find counted " + JSON.stringify(first) + ", the page has " + expected)
	const next = (first.active % expected) + 1
	browser.run(search)
	yield* until("the next match", () => found()?.active === next)
	// WebKit makes its active match the page's selection; Chromium marks it without selecting it.
	if (heading === "WebKit" && (yield* page.run("getSelection().toString().toLowerCase()")) !== "engine")
		return yield* Effect.die("Find did not select its match in the page")
	// Matches far below the fold: stepping to each must bring it into view, as WebKit and Chromium 160 do
	// themselves and an older Chromium, which finds a match without scrolling to it, is told to.
	const far = 4
	yield* page.run(
		`(()=>{const d=document.createElement("div");d.id="bark-find-far";d.style.cssText="position:absolute;top:2000px;left:0";` +
			`for(let i=0;i<${far};i++){const p=document.createElement("p");p.className="bark-find-far";p.textContent="zebrafind "+i;p.style.cssText="margin:0;height:3000px";d.append(p)}` +
			`document.body.append(d);scrollTo(0,0);return true})()`,
	)
	const inView = `[...document.querySelectorAll(".bark-find-far")].findIndex((p)=>{const top=p.getBoundingClientRect().top;return top>=0&&top<innerHeight-20})`
	const farFind = ShellCommand.cases.FindInPage.make({ text: "zebrafind", forward: true })
	// Zoomed too: Chromium says where a match is in pixels its zoom enlarged.
	const unzoomed = page.zoom()
	for (const zoom of [unzoomed, unzoomed * 2]) {
		page.setZoom(zoom)
		yield* page.run("scrollTo(0,0),true")
		const seen: Array<number> = []
		for (let step = 0; step <= far; step++) {
			browser.run(farFind)
			const last = seen.at(-1)
			const index = yield* page.run(inView).pipe(
				Effect.repeat({
					schedule: Schedule.spaced(100),
					until: (now) => typeof now === "number" && now >= 0 && now !== last,
				}),
				Effect.timeout("5 seconds"),
				Effect.orElseSucceed(() => -1),
			)
			if (typeof index !== "number" || index < 0)
				return yield* Effect.die(
					`Find at zoom ${zoom} did not scroll to match ${step + 1} of ${far}; it showed ` +
						JSON.stringify(seen),
				)
			seen.push(index)
		}
		if (new Set(seen).size !== far)
			return yield* Effect.die(
				`Find at zoom ${zoom} did not scroll through its matches: ` + JSON.stringify(seen),
			)
		console.log("Find scrolled to each of", far, "matches below the fold at zoom", zoom, seen.join(", "))
	}
	page.setZoom(unzoomed)
	browser.run(ShellCommand.cases.FindInPage.make({ text: "", forward: true }))
	yield* page.run(`document.getElementById("bark-find-far")?.remove();scrollTo(0,0);true`)
	// What clearing undoes differs by engine. WebKit's match was the page's selection, checked above: it
	// is collapsed again. Chromium marks its match without selecting it, and no script can see the mark:
	// what is checked is that Chromium ended its search, so the same words searched again start a new one
	// at the first search's match, rather than step on from the match it was left at.
	if (heading === "WebKit") yield* inPage("the match to be cleared", page, "getSelection().isCollapsed")
	else {
		browser.run(search)
		yield* until("the search after clearing", () => (found()?.active ?? 0) > 0)
		const again = found()
		if (again?.matches !== expected || again.active !== first.active)
			return yield* Effect.die(
				"Chromium's search went on after it was cleared: " +
					JSON.stringify(again) +
					", first " +
					first.active,
			)
		browser.run(ShellCommand.cases.FindInPage.make({ text: "", forward: true }))
	}
	browser.run(ShellCommand.cases.CloseOverlay.make({}))
	yield* settled
	console.log("Find counted", expected, "matches, stepped to", next, "and cleared its match")

	// Each is a sheet over the window, which a smoke run's host answers with its first button: a hidden
	// window takes a sheet as a shown one does, so this is checked offscreen too.
	const said = yield* page.run(
		`(()=>{const yes=confirm("Bark engine check: confirm");const typed=prompt("Bark engine check: prompt","typed");alert("Bark engine check: alert");return yes+"|"+typed})()`,
	)
	if (said !== "true|typed") return yield* Effect.die("A page's dialogs answered " + String(said))
	console.log("A page's confirm, prompt and alert were shown and answered in turn")

	const asking = browser.openTab(new URL(CHECK_SIGN_IN.path, address).href, true, "Today")
	yield* until("to be asked to sign in", () => browser.state().signIn?.realm === CHECK_SIGN_IN.realm)
	const signIn = browser.state().signIn
	const signed = browser.contentsOf(asking)
	if (!signIn || !signed || signIn.proxy || signIn.host !== new URL(address).host)
		return yield* Effect.die("The sign-in was asked wrongly: " + JSON.stringify(signIn))
	browser.run(
		ShellCommand.cases.AnswerSignIn.make({
			id: signIn.id,
			credentials: { username: CHECK_SIGN_IN.username, password: CHECK_SIGN_IN.password },
		}),
	)
	yield* inPage(
		"the page behind the sign-in",
		signed,
		`document.querySelector("h1")?.textContent===${JSON.stringify(CHECK_SIGN_IN.heading)}`,
	)
	browser.run(ShellCommand.cases.CloseTab.make({ id: asking }))
	yield* settled
	console.log("A server's sign-in was asked for, answered, and let the page in")

	yield* page.run(
		`(()=>{const a=document.createElement("a");a.href="mailto:check@bark.invalid";document.body.appendChild(a);a.click();a.remove();return true})()`,
	)
	yield* until("to be asked to open Mail", () => browser.state().prompt?.link?.scheme === "mailto")
	const prompt = browser.state().prompt
	if (!prompt || !prompt.permissions.includes("Apps"))
		return yield* Effect.die("The link for another app was asked wrongly: " + JSON.stringify(prompt))
	// Refused, so that no other app opens over the test.
	browser.run(ShellCommand.cases.AnswerPermissionPrompt.make({ id: prompt.id, answer: "Dismiss" }))
	yield* until("the prompt to go", () => browser.state().prompt === null)
	yield* settled
	yield* unmoved
	console.log("A mailto: link asked before opening", prompt.link?.app ?? "another app", "and left the page")

	// A page that goes Back and Forward by itself, as a swipe does: the tab must follow its list.
	const from = new URL(CHECK_LINK.path, address).href
	const onward = new URL("/", address).href
	const walking = browser.openTab(from, true, "Today")
	const walker = browser.contentsOf(walking)
	if (!walker) return yield* Effect.die("The tab to go back in has no page")
	const walked = (url: string, back: boolean, forward: boolean) => () => {
		const at = browser.state().tabs.find((each) => each.id === walking)
		// The page's own address too: a new tab loads once its site's cookies are synced, a moment after the
		// tab says where it goes.
		return (
			at?.url === url &&
			walker.url() === url &&
			at.canGoBack === back &&
			at.canGoForward === forward &&
			!walker.isLoading()
		)
	}
	yield* until("the page to go back to", walked(from, false, false))
	browser.run(ShellCommand.cases.NavigateTab.make({ id: walking, input: onward }))
	yield* until("the page to go back from", walked(onward, true, false))
	yield* walker.run("history.back();true")
	yield* until("the tab to follow the page's own Back", walked(from, false, true))
	yield* walker.run("history.forward();true")
	yield* until("the tab to follow the page's own Forward", walked(onward, true, false))
	yield* walker.run(`history.pushState(null,"","/pushed");true`)
	yield* until("the entry the page added", walked(new URL("/pushed", address).href, true, false))
	yield* walker.run("history.back();true")
	yield* until("the tab to follow Back within the document", walked(onward, true, true))
	if (heading === "Chromium") {
		// A form's answer is told from a page its address loads (`Commit`'s `post`): the shell loads the second
		// again in WebKit where its site plays there, and never the first (`engine-asks.ts`).
		const posts = new Map<string, boolean>()
		const listening = yield* Effect.forkChild(
			forEachEvent(
				walker.events,
				(event) =>
					Effect.sync(() => {
						if (PageEvent.$is("Navigated")(event)) posts.set(event.url, event.post === true)
					}),
				"The posting page's event",
			),
			{ startImmediately: true },
		)
		const answer = new URL(CHECK_UPLOAD, address).href
		const got = new URL(CHECK_COOKIES.show, address).href
		const redirect = new URL(CHECK_COOKIES.redirect, address)
		redirect.searchParams.set("to", got)
		const post = (to: string) =>
			walker.run(
				`(()=>{const f=document.createElement("form");f.method="post";f.action=${JSON.stringify(to)};document.body.appendChild(f);f.submit();return true})()`,
			)
		yield* post(answer)
		yield* until("the form's answer", () => posts.has(answer) && !walker.isLoading())
		yield* post(redirect.href)
		yield* until("the page a form's answer led to", () => posts.has(got) && !walker.isLoading())
		yield* Fiber.interrupt(listening)
		if (posts.get(answer) !== true || posts.get(got) !== false)
			return yield* Effect.die("A form's answer was not told: " + JSON.stringify([...posts]))
		console.log("A form's answer was told from the page it led to")
	}
	browser.run(ShellCommand.cases.CloseTab.make({ id: walking }))
	yield* settled
	console.log("A page's own Back, Forward and pushState kept its tab's Back and Forward right")

	// The media player's next track reaches the page's own handler only once the page has said it has one
	// (`media-page.ts`): this is the report coming in and the button going back.
	yield* page.run(
		`(()=>{navigator.mediaSession.metadata=new MediaMetadata({title:"Bark check"});navigator.mediaSession.setActionHandler("nexttrack",()=>{window.barkCheckNext=true});return true})()`,
	)
	yield* Effect.sync(() =>
		browser.run(ShellCommand.cases.ControlMedia.make({ id: home, action: "NextTrack" })),
	).pipe(
		Effect.andThen(page.run("window.barkCheckNext===true")),
		Effect.repeat({ schedule: Schedule.spaced(40), until: (value) => value === true }),
		Effect.timeout("10 seconds"),
		Effect.tapError(() =>
			Effect.sync(() => console.error("Timed out waiting for the player's next track")),
		),
	)
	// The player's progress bar seeks through the page's own `seekto` handler.
	yield* page.run(
		`(()=>{navigator.mediaSession.setActionHandler("seekto",(details)=>{window.barkCheckSeek=details.seekTime});return true})()`,
	)
	yield* Effect.sync(() => browser.run(ShellCommand.cases.SeekMedia.make({ id: home, position: 7 }))).pipe(
		Effect.andThen(page.run("window.barkCheckSeek===7")),
		Effect.repeat({ schedule: Schedule.spaced(40), until: (value) => value === true }),
		Effect.timeout("10 seconds"),
		Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for the player's seek"))),
	)
	console.log("The page told of its media, and the player's next track and seek ran its handlers")

	// A video still playing as it leaves Picture in Picture went back to its tab, which comes forward. It
	// plays two seconds of silence, over and over, with its sound on: WebKit pauses a muted one when its
	// page is hidden. It is too small to be floated as its tab is left.
	yield* page.run(
		`(()=>{const v=${silence("video", "bark-check-video")};v.width=8;v.play().catch(()=>{});return true})()`,
		true,
	)
	yield* inPage(
		"the video to play",
		page,
		`(v=>!v.paused&&v.currentTime>0)(document.getElementById("bark-check-video"))`,
	)
	const away = browser.openTab("about:blank", true, "Today")
	yield* until("another tab in front", () => browser.activeTabId() === away)
	yield* page.run(
		`(()=>{document.getElementById("bark-check-video").dispatchEvent(new Event("leavepictureinpicture"));return true})()`,
	)
	yield* until("the video's tab to come back", () => browser.activeTabId() === home)
	yield* page.run(
		`(()=>{const v=document.getElementById("bark-check-video");v.pause();URL.revokeObjectURL(v.src);v.remove();return true})()`,
	)
	browser.run(ShellCommand.cases.CloseTab.make({ id: away }))
	yield* settled
	yield* unmoved
	console.log("A video back from Picture in Picture brought its tab forward")

	// The tab's sound indicator: a media element playing with its sound on is heard, in WebKit from
	// `_isPlayingAudio` and in Chromium from the page's own media elements (`sound-page.ts`). Played as a
	// person's press plays it, so a hidden window checks it too.
	yield* page.run(
		`(()=>{const a=${silence("audio", "bark-check-sound")};return a.play().then(()=>true)})()`,
		true,
	)
	yield* until("the tab to be heard", () => tab()?.audible === true)
	browser.run(ShellCommand.cases.ToggleTabMuted.make({ id: home }))
	yield* until("the tab to be muted", () => tab()?.muted === true && page.isMuted())
	// WebKit plays nothing of a muted page, and says so by no longer counting it as playing; Chromium
	// silences the page's sound where it leaves the page, which goes on playing.
	const silenced = yield* until("a muted page to stop being heard", () => tab()?.audible === false).pipe(
		Effect.timeout("3 seconds"),
		Effect.as(true),
		Effect.orElseSucceed(() => false),
	)
	browser.run(ShellCommand.cases.ToggleTabMuted.make({ id: home }))
	yield* until("the tab to be heard again", () => tab()?.muted === false && tab()?.audible === true)
	yield* page.run(
		`(()=>{const a=document.getElementById("bark-check-sound");a.pause();URL.revokeObjectURL(a.src);a.remove();return true})()`,
	)
	yield* until("the tab to fall silent", () => tab()?.audible === false)
	yield* unmoved
	console.log(
		"A playing page was heard, and silent once it stopped;",
		silenced ? "muting it stopped its sound" : "muted, it was still counted as playing",
	)

	if (!click) return console.log("No window on screen: ⌘-click and Web Audio were not checked")

	// The overlay's view lets the page have the pointer a moment after the state says a prompt went,
	// so a press is made again until the page has felt one, or until what it does is `done`. Each is
	// given a second first: a Chromium page may feel one later than a quarter of a second, and a ⌘-click
	// pressed again opened a second tab after the first was closed, in front of the next check.
	const press = (
		keys?: { readonly command: boolean; readonly shift: boolean; readonly option?: boolean },
		done: () => boolean = () => false,
	) => {
		const felt = Effect.suspend(() =>
			done() ? Effect.succeed(true) : page.run("window.barkCheckPress===true"),
		).pipe(
			Effect.repeat({ schedule: Schedule.spaced(50), until: (said) => said === true }),
			Effect.timeout("1 second"),
			Effect.orElseSucceed(() => false),
		)
		return page.run("window.barkCheckPress=false;true").pipe(
			Effect.andThen(
				Effect.sync(() => click(page, 80, 40, keys)).pipe(
					Effect.andThen(felt),
					Effect.repeat({ until: (said) => said === true }),
				),
			),
			Effect.timeout("10 seconds"),
			Effect.tapError(() =>
				Effect.sync(() => console.error("Timed out waiting for the page to feel a press")),
			),
		)
	}
	const opened = new URL(CHECK_LINK.path, address).href
	const others = () => browser.state().tabs.filter((each) => each.id !== home && each.url === opened)
	yield* page.run(
		`(()=>{const a=document.createElement("a");a.id="bark-check-press";a.href=${JSON.stringify(opened)};a.style.cssText=${JSON.stringify(TARGET)};a.addEventListener("click",()=>{window.barkCheckPress=true});document.body.appendChild(a);return true})()`,
	)
	for (const shift of [false, true]) {
		yield* press({ command: true, shift }, () => others().length > 0)
		yield* until(shift ? "⇧⌘-click to open a tab in front" : "⌘-click to open a tab behind", () => {
			const front = others().some((each) => each.id === browser.activeTabId())
			return others().length > 0 && front === shift
		})
		yield* unmoved
		for (const other of others()) browser.run(ShellCommand.cases.CloseTab.make({ id: other.id }))
		yield* settled
	}
	yield* page.run(`(()=>{document.getElementById("bark-check-press").remove();return true})()`)
	console.log("⌘-click opened its link in a tab behind, ⇧⌘-click in a tab in front")

	// A ⇧-click opens its link in Peek only from Bark's isolated world in the page (`isolated-page.ts`),
	// whose line the page's own scripts cannot reach. The page has no handle on that line, so it says a
	// click on the line it does have (the media player's) right after a person's ⇧ press on the page, held
	// as the press was: the shell would answer that click (`Pressed`), so only the hosts' refusal of the
	// link channel on the page's own line keeps it from opening Peek.
	if (
		(yield* page.run(
			`typeof window.__barkIsolated==="undefined"&&window.webkit?.messageHandlers?.barkIsolated===undefined`,
		)) !== true
	)
		return yield* Effect.die("The page's own scripts can reach Bark's isolated world's line")
	// No link where the press lands: the press is a person's, the click on a link only the page's.
	yield* page.run(
		`(()=>{document.getElementById("bark-check-press")?.remove();const d=document.createElement("div");d.id="bark-check-press";d.style.cssText=${JSON.stringify(TARGET)};d.addEventListener("click",()=>{window.barkCheckPress=true});document.body.appendChild(d);return true})()`,
	)
	yield* press({ command: false, shift: true })
	const forged = yield* page.run(
		`(()=>{const m={channel:"link",payload:{_tag:"Click",url:${JSON.stringify(opened)},keys:{shift:true,alt:false,meta:false,ctrl:false}}};if(typeof window.__barkMedia==="function"){window.__barkMedia(JSON.stringify(m));return true}const line=window.webkit?.messageHandlers?.barkMedia;if(line){line.postMessage(m);return true}return false})()`,
	)
	if (forged !== true) return yield* Effect.die("The page had no line of its own to say a click on")
	yield* Effect.sleep(500)
	if (browser.state().overlay !== null || others().length > 0)
		return yield* Effect.die(
			"A click the page said itself opened " + (browser.state().overlay?._tag ?? "a tab"),
		)
	// A link of its own, where the press lands: the page may have drawn its document again since.
	yield* page.run(
		`(()=>{document.getElementById("bark-check-press")?.remove();const a=document.createElement("a");a.id="bark-check-press";a.href=${JSON.stringify(opened)};a.style.cssText=${JSON.stringify(TARGET)};a.addEventListener("click",()=>{window.barkCheckPress=true});document.body.appendChild(a);return true})()`,
	)
	yield* press({ command: false, shift: true })
	yield* until("⇧-click to open its link in Peek", () => browser.state().overlay?._tag === "Peek")
	browser.run(ShellCommand.cases.CloseOverlay.make({}))
	yield* settled
	yield* unmoved
	console.log(
		"A ⇧-click the page said itself, just after a person's ⇧ press, opened nothing; a person's opened Peek",
	)

	// A link dropped at the page's edge opens in Split View only from Bark's isolated world
	// (`split-link-page.ts`): one the page says on its own line, as a script of its could, opens nothing.
	const forgedDrop = yield* page.run(
		`(()=>{const m={channel:"splitLink",payload:{_tag:"Drop",url:${JSON.stringify(opened)},x:0,y:0,width:1,height:1}};if(typeof window.__barkMedia==="function"){window.__barkMedia(JSON.stringify(m));return true}const line=window.webkit?.messageHandlers?.barkMedia;if(line){line.postMessage(m);return true}return false})()`,
	)
	if (forgedDrop !== true) return yield* Effect.die("The page had no line of its own to say a drop on")
	yield* Effect.sleep(500)
	if (others().length > 0 || browser.state().splits.length > 0)
		return yield* Effect.die("A drop the page said itself opened a pane in Split View")
	console.log("A drop the page said itself on its own line opened nothing")

	// ⌥-click opens its link in Split View beside the page, where both engines would download it: Bark's
	// isolated world takes the click behind the person's press (`link-page.ts`), and the shell opens it.
	yield* page.run(
		`(()=>{document.getElementById("bark-check-press")?.remove();const a=document.createElement("a");a.id="bark-check-press";a.href=${JSON.stringify(opened)};a.style.cssText=${JSON.stringify(TARGET)};a.addEventListener("click",()=>{window.barkCheckPress=true});document.body.appendChild(a);return true})()`,
	)
	const downloads = browser.state().downloads.length
	const split = () => {
		const [other] = others()
		return (
			other !== undefined &&
			home !== undefined &&
			browser.state().splits.some((each) => each.tabs.includes(home) && each.tabs.includes(other.id))
		)
	}
	// A page has one modified click answered a second (`MODIFIED_CLICK_GAP_MS`): the ⇧-click above was one.
	yield* Effect.sleep(1_200)
	yield* press({ command: false, shift: false, option: true }, split)
	yield* until("⌥-click to open its link in Split View", split)
	if (browser.state().downloads.length !== downloads)
		return yield* Effect.die("⌥-click downloaded its link as well as opening it in Split View")
	if (others().length !== 1)
		return yield* Effect.die(`⌥-click opened ${others().length} tabs for its link, not one`)
	yield* unmoved
	for (const other of others()) browser.run(ShellCommand.cases.CloseTab.make({ id: other.id }))
	if (home !== undefined) browser.run(ShellCommand.cases.SelectTab.make({ id: home }))
	yield* settled
	console.log("⌥-click opened its link in Split View beside the page, and downloaded nothing")

	// Web Audio is heard by WebKit alone: CEF says a page plays only to an `AudioHandler`, which takes the
	// sound from the speakers, and Chromium's pages say only what their media elements play
	// (`docs/rune-chromium.md`).
	if (heading !== "WebKit") return console.log("Chromium's tabs do not hear Web Audio: it was not checked")

	// A tone too quiet to hear, which WebKit still counts as playing.
	yield* page.run(
		`(()=>{const b=document.createElement("button");b.id="bark-check-press";b.style.cssText=${JSON.stringify(TARGET)};b.onclick=()=>{window.barkCheckPress=true;const audio=new AudioContext();const tone=audio.createOscillator();const quiet=audio.createGain();quiet.gain.value=0.00002;tone.connect(quiet).connect(audio.destination);tone.start();window.barkCheckSound=audio};document.body.appendChild(b);return true})()`,
	)
	yield* press()
	yield* until("the tab to be heard", () => tab()?.audible === true).pipe(
		Effect.tapError(() =>
			page
				.run("String(window.barkCheckSound?.state)")
				.pipe(Effect.map((state) => console.error("The page's sound is", state))),
		),
	)
	yield* page.run(
		`(()=>{window.barkCheckSound.close();document.getElementById("bark-check-press").remove();return true})()`,
	)
	yield* until("the tab to fall silent", () => tab()?.audible === false)
	yield* unmoved
	console.log("A page playing Web Audio was heard, and silent once it stopped")
})

/** A picture's pixels, as RGB(A) rows from its top left. */
interface Pixels {
	readonly width: number
	readonly height: number
	readonly channels: number
	readonly data: Uint8Array
}

/**
 * The pixels of a PNG an engine took of its page (`Page.capture`): 8-bit RGB or RGBA, not interlaced, as
 * Chromium and WebKit write theirs. Another kind is none.
 */
const pngPixels = (png: Uint8Array): Pixels | undefined => {
	const bytes = Buffer.from(png)
	if (bytes.length < 33 || bytes.toString("latin1", 12, 16) !== "IHDR") return undefined
	const width = bytes.readUInt32BE(16)
	const height = bytes.readUInt32BE(20)
	const color = bytes[25]
	if (bytes[24] !== 8 || (color !== 2 && color !== 6) || bytes[28] !== 0) return undefined
	const channels = color === 6 ? 4 : 3
	const chunks: Array<Buffer> = []
	for (let at = 8; at + 8 <= bytes.length;) {
		const length = bytes.readUInt32BE(at)
		if (bytes.toString("latin1", at + 4, at + 8) === "IDAT")
			chunks.push(bytes.subarray(at + 8, at + 8 + length))
		at += 12 + length
	}
	const raw = inflateSync(Buffer.concat(chunks))
	const stride = width * channels
	const data = new Uint8Array(stride * height)
	// Each row says how it was filtered against the row above and the pixel before (PNG's filters 0 to 4).
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)] ?? 0
		for (let i = 0; i < stride; i++) {
			const at = y * stride + i
			const left = i >= channels ? (data[at - channels] ?? 0) : 0
			const up = y > 0 ? (data[at - stride] ?? 0) : 0
			const corner = i >= channels && y > 0 ? (data[at - stride - channels] ?? 0) : 0
			const estimate = left + up - corner
			const near = (value: number) => Math.abs(estimate - value)
			const paeth =
				near(left) <= near(up) && near(left) <= near(corner)
					? left
					: near(up) <= near(corner)
						? up
						: corner
			const predicted =
				filter === 1
					? left
					: filter === 2
						? up
						: filter === 3
							? Math.floor((left + up) / 2)
							: filter === 4
								? paeth
								: 0
			data[at] = ((raw[y * (stride + 1) + 1 + i] ?? 0) + predicted) & 255
		}
	}
	return { width, height, channels, data }
}

/** The page the drawn-after-scrolling check scrolls: three colours of bands under a sticky header. */
const SCROLLER = `(()=>{document.head.innerHTML="<style>html,body{margin:0}body{height:4000px;background:linear-gradient(rgb(200,0,0) 0 200px,rgb(0,0,200) 200px 400px,rgb(0,160,0) 400px 600px,rgb(200,0,0) 600px)}header{position:sticky;top:0;height:60px;background:rgb(255,0,255);backdrop-filter:blur(8px)}nav{position:fixed;left:0;top:0;width:40px;height:100vh;background:rgb(0,0,0)}</style>";document.body.innerHTML="<header></header><nav></nav>";scrollTo(0,0);return true})()`

/**
 * Whether `scrolled`, the page in front, is drawn as it is scrolled once pictured twice at once: what is
 * wrong, or nothing. `load` puts the banded page in it first (`SCROLLER`); the check that made it behind
 * has already. The host fuzzer (`fuzz.ts`) runs it on whatever tab is in front.
 */
export const scrolledDrawWrong = Effect.fn("Trial.scrolledDrawWrong")(function* (
	scrolled: Page,
	load: boolean,
) {
	if (load) yield* scrolled.run(SCROLLER)
	// A page made behind is laid out at its size once it shows.
	const width = yield* scrolled.run("innerWidth").pipe(
		Effect.repeat({
			schedule: Schedule.spaced(40),
			until: (each) => typeof each === "number" && each >= 100,
		}),
		Effect.timeout("10 seconds"),
		Effect.orElseSucceed(() => 0),
	)
	if (typeof width !== "number" || width < 100) return "The page shown is " + String(width) + " wide"
	yield* Effect.sleep("300 millis")
	yield* Effect.all([scrolled.snapshot(320), scrolled.snapshot(320)], { concurrency: "unbounded" })
	yield* scrolled.run("scrollTo(0,300);scrollY")
	yield* Effect.sleep("300 millis")
	if ((yield* scrolled.run("scrollY")) !== 300) return "The page did not scroll"
	// The engine's own picture of what it draws, which the page's own layout cannot tell.
	const shot = Option.getOrUndefined(yield* scrolled.capture.pipe(Effect.orDie))
	const pixels = shot && pngPixels(shot)
	if (pixels === undefined) return "The engine took no picture of the page it can read"
	const scale = pixels.width / width
	const colour = (x: number, y: number) => {
		const at = (Math.round(y * scale) * pixels.width + Math.round(x * scale)) * pixels.channels
		return [pixels.data[at] ?? 0, pixels.data[at + 1] ?? 0, pixels.data[at + 2] ?? 0]
	}
	// Which of the page's colours, or black or white, a pixel is nearest: the engine's picture is in the
	// screen's colours, not exactly the page's.
	const PALETTE = {
		header: [255, 0, 255],
		red: [200, 0, 0],
		blue: [0, 0, 200],
		green: [0, 160, 0],
		black: [0, 0, 0],
		white: [255, 255, 255],
	} as const
	const nearest = (found: ReadonlyArray<number>) => {
		const distance = (want: ReadonlyArray<number>) =>
			found.reduce((sum, value, index) => sum + (value - (want[index] ?? 0)) ** 2, 0)
		return Object.entries(PALETTE).reduce((best, each) =>
			distance(each[1]) < distance(best[1]) ? each : best,
		)[0]
	}
	const top = colour(width / 2, 20)
	const under = colour(width / 2, 150)
	// At 300 down, 150 points from the top shows the band from 400 to 600 of the page.
	if (nearest(top) !== "header" || nearest(under) !== "green")
		return (
			"The page scrolled 300 down is drawn wrongly: its header's place is " +
			top.join(",") +
			" and below it " +
			under.join(",")
		)
	return undefined
})

/**
 * A page made behind another tab, as each tab Bark restores at launch is, then shown, pictured twice at
 * once (a tab's snapshot after its load stops, and again as it is left) and scrolled, is drawn scrolled:
 * its sticky header at the top of the page and what is under it 300 pixels further down. Chromium takes a
 * picture of a clip by emulating a viewport over the page and putting back what it found: two at once once
 * left one emulated, which moved the whole page down by as much as it was scrolled, with black above,
 * until it reloaded.
 */
/** Another site than `site`'s, so a tab of it has a renderer of its own. */
const otherSite = (site: string) => {
	const other = new URL(site)
	other.hostname = other.hostname === "localhost" ? "127.0.0.1" : "localhost"
	return other
}

/**
 * A Chromium tab whose renderer goes (a crash, the system ending it for memory) is the tab's problem, not
 * Bark's: it says so with Reload, and Reload brings the page back. Chrome put its sad tab in the tab's
 * BrowserView, which a tab in CEF's window has none of, and took Bark with it (`embedder-window-guards.patch`).
 * `chrome://kill` ends the renderer as a crash would, with no crash report.
 */
export const checkRendererGone = Effect.fn("Trial.checkRendererGone")(function* (site: string) {
	const browser = yield* Browser
	const home = browser.activeTabId()
	const until = (what: string, ready: () => boolean, patience: Duration.Input = "10 seconds") =>
		Effect.sync(ready).pipe(
			Effect.repeat({ schedule: Schedule.spaced(20), until: Boolean }),
			Effect.timeout(patience),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
		)
	const other = otherSite(site)
	const id = browser.openTab(new URL("/", other).href, false, "Today")
	yield* until("the tab behind", () => browser.contentsOf(id) !== undefined)
	const page = browser.contentsOf(id)
	if (page === undefined) return yield* Effect.die("The tab behind has no page")
	yield* until("the tab behind to load", () => page.url().startsWith(other.origin) && !page.isLoading())
	const problem = () => browser.state().tabs.find((tab) => tab.id === id)?.problem?._tag
	page.load("chrome://kill")
	yield* until("the tab's renderer to go", () => problem() === "Crashed")
	browser.run(ShellCommand.cases.ReloadTab.make({ id }))
	// A new renderer for the page, on a loaded CI runner, has taken longer than the other steps' ten seconds.
	yield* until(
		"the page to come back",
		() => problem() === undefined && !page.isLoading(),
		"30 seconds",
	).pipe(
		Effect.tapError(() =>
			Effect.sync(() =>
				console.error(
					`The reloaded tab's problem: ${problem() ?? "none"}; loading: ${page.isLoading()}`,
				),
			),
		),
	)
	if ((yield* page.run("location.origin")) !== other.origin)
		return yield* Effect.die("Reload did not bring the page back")
	browser.run(ShellCommand.cases.CloseTab.make({ id }))
	yield* until(
		"the tab to be gone",
		() => browser.contentsOf(id) === undefined && browser.activeTabId() === home,
	)
	console.log("A tab whose renderer went said so, and Reload brought its page back")
})

/**
 * Stop Loading (⌘.) on a page whose next one is late (`CHECK_SLOW`): the load ends at once, the page it was
 * on stays with nothing said over it, and the late one never comes. WebKit said nothing of a load stopped
 * before it had started, and the tab loaded for good.
 */
export const checkStopLoading = Effect.fn("Trial.checkStopLoading")(function* (site: string) {
	const browser = yield* Browser
	const home = browser.activeTabId()
	const until = (what: string, ready: () => boolean) =>
		Effect.sync(ready).pipe(
			Effect.repeat({ schedule: Schedule.spaced(20), until: Boolean }),
			Effect.timeout("10 seconds"),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
		)
	const url = new URL("/", site).href
	const id = browser.openTab(url, true, "Today")
	yield* until("the tab to stop", () => browser.contentsOf(id) !== undefined)
	const page = browser.contentsOf(id)
	if (page === undefined) return yield* Effect.die("The tab to stop has no page")
	const tab = () => browser.state().tabs.find((each) => each.id === id)
	yield* until("the tab to stop to load", () => page.url() === url && tab()?.loading === false)
	let started = 0
	yield* forEachEvent(
		page.events,
		(event) => Effect.sync(() => void (event._tag === "StartedLoading" && started++)),
		"The page to stop's event",
	).pipe(Effect.forkScoped({ startImmediately: true }))
	// Stopped as it is asked for, before the engine has said a word of it, and once it is on its way.
	for (const when of ["AsAsked", "Started"] as const) {
		const before = started
		page.load(new URL(CHECK_SLOW.path, site).href)
		yield* until(`the late page to load (${when})`, () =>
			when === "AsAsked" ? tab()?.loading === true : started > before,
		)
		const asked = yield* Clock.currentTimeMillis
		browser.runUserAction("StopLoading", "Menu")
		yield* until(`the load to stop (${when})`, () => tab()?.loading === false)
		const took = (yield* Clock.currentTimeMillis) - asked
		if (took >= CHECK_SLOW.delay)
			return yield* Effect.die(`The load ran on for ${took}ms after Stop (${when})`)
		if (page.url() !== url || tab()?.problem !== null)
			return yield* Effect.die(`Stopped, the tab is at ${page.url()} with ${tab()?.problem?._tag}`)
	}
	if ((yield* page.run("document.querySelector('h1')?.textContent")) === CHECK_SLOW.heading)
		return yield* Effect.die("The late page came though its load was stopped")
	browser.run(ShellCommand.cases.CloseTab.make({ id }))
	yield* until(
		"the stopped tab to be gone",
		() => browser.contentsOf(id) === undefined && browser.activeTabId() === home,
	)
	console.log("Stop Loading ended a late page's load and left the page before it")
}, Effect.scoped)

/** How many new tabs `checkEarlyPopup` opens a window from before their first page comes. */
const EARLY_POPUP_TRIES = 12

/**
 * A window a script opens from a new tab before its first page comes. When the page needs a frame of its
 * own and the tab's first frame is not yet live, Chromium makes the page's frame current at once (an
 * early swap), and its renderer runs script from then on, though the page has not come. A window opened
 * from there crashed Chromium: it copies its opener's state of the web platform's features, which the
 * frame had not been given (`early-rfh-swap-runtime-features.patch`). Whether the frame is live first is a race, so the
 * check opens a window from several tabs, each as soon as it has a page. The check site answers late
 * (`CHECK_SLOW`), so the script runs before the page comes. Nothing a person does runs one there, but
 * Bark's own scripts and an agent's do.
 */
export const checkEarlyPopup = Effect.fn("Trial.checkEarlyPopup")(function* (site: string) {
	const browser = yield* Browser
	const home = browser.activeTabId()
	const until = (what: string, ready: () => boolean) =>
		Effect.sync(ready).pipe(
			Effect.repeat({ schedule: Schedule.spaced(20), until: Boolean }),
			Effect.timeout("10 seconds"),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
		)
	const slow = new URL(CHECK_SLOW.path, otherSite(site)).href
	let early = 0
	for (let tries = 1; tries <= EARLY_POPUP_TRIES; tries++) {
		const id = browser.openTab(slow, false, "Today")
		yield* until("the late tab's page", () => browser.contentsOf(id) !== undefined)
		const page = browser.contentsOf(id)
		if (page === undefined) return yield* Effect.die("The late tab has no page")
		// Pressed as a person presses it: Chromium blocks a window a script opens on its own.
		const opened = yield* page
			.run(
				`(()=>{const w=window.open("about:blank","early","popup,width=320,height=240");if(w)w.close();return {opened:!!w,at:location.href}})()`,
				true,
			)
			.pipe(Effect.retry({ schedule: Schedule.spaced(20), times: 50 }))
		const said = typeof opened === "object" && opened !== null ? opened : {}
		if (!("opened" in said) || said.opened !== true)
			return yield* Effect.die(
				"A tab on its first navigation opened no window: " + JSON.stringify(opened),
			)
		if ("at" in said && said.at === "about:blank") early++
		if (tries === EARLY_POPUP_TRIES) {
			yield* until("the late page to come", () => page.url() === slow && !page.isLoading())
			if ((yield* page.run("document.querySelector('h1').textContent")) !== CHECK_SLOW.heading)
				return yield* Effect.die("The late page did not come after the window")
		}
		browser.run(ShellCommand.cases.CloseTab.make({ id }))
		yield* until(
			"the late tab to be gone",
			() => browser.contentsOf(id) === undefined && browser.activeTabId() === home,
		)
	}
	if (early === 0) return yield* Effect.die("No script ran before its tab's first page came")
	console.log(
		`${early} of ${EARLY_POPUP_TRIES} new tabs opened a window from script before their first page came`,
	)
})

/**
 * Bark's ad and tracker blocking, on the engine's own pages: the check site's blocking page loads a script
 * from a host on the list (`CHECK_BLOCKING`), which the engine stops. An engine that counts what it blocks
 * shows it in the site's controls. Pausing blocking on the site loads the page again, and the script with
 * it; resuming blocks it again.
 */
export const checkContentBlocking = Effect.fn("Trial.checkContentBlocking")(function* (page: Page) {
	const browser = yield* Browser
	const home = browser.activeTabId()
	if (home === null) return yield* Effect.die("No tab is in front to come back to")
	const until = (what: string, ready: () => boolean) =>
		Effect.sync(ready).pipe(
			Effect.repeat({ schedule: Schedule.spaced(30), until: Boolean }),
			Effect.timeout("10 seconds"),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
		)
	// On a site of its own, which the smoke run's page rules name (`TRIAL_SITE`) and no other check is on.
	const address = new URL(CHECK_BLOCKING.page, page.url())
	address.hostname = CHECK_BLOCKING.host
	const url = address.href
	const id = browser.openTab(url, true, "Today")
	yield* until("the blocking page", () => {
		const made = browser.contentsOf(id)
		return made !== undefined && made.url() === url && !made.isLoading()
	})
	const blocking = browser.contentsOf(id)
	if (blocking === undefined) return yield* Effect.die("The blocking page has no tab")
	/** What became of the page's tracker script (or the one it was redirected to), once the page knows. */
	const tracker = (what: string, name = "barkTracker") =>
		blocking.run(`window.${name}`).pipe(
			Effect.repeat({
				schedule: Schedule.spaced(50),
				until: (each) => each === "loaded" || each === "failed",
			}),
			Effect.timeout("10 seconds"),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
		)
	/**
	 * What the page's elements and scripts came to (`BLOCKING_PAGE_RESULTS`), against what `when` expects: in
	 * a new tab's first document as in any later one (`install_scripts`).
	 */
	const pageIs = (when: keyof typeof BLOCKING_PAGE_RESULTS) =>
		Effect.gen(function* () {
			const said = yield* blocking.run("window.barkPage").pipe(
				Effect.repeat({ schedule: Schedule.spaced(50), until: (each) => typeof each === "string" }),
				Effect.timeout("10 seconds"),
				Effect.tapError(() =>
					Effect.sync(() => console.error("Timed out waiting for the page's rules")),
				),
			)
			const expected = JSON.stringify(BLOCKING_PAGE_RESULTS[when])
			if (said !== expected)
				return yield* Effect.die(
					`With blocking ${when}, the page's rules came to ${String(said)}, not ${expected}`,
				)
		})
	const site = () => browser.state().site?.blocking
	/** Its Service Worker's fetch of the tracker, which no page makes: "none" if it could not register one. */
	const worker = (what: string) =>
		blocking.run("window.barkWorker").pipe(
			Effect.repeat({ schedule: Schedule.spaced(50), until: (each) => each !== "waiting" }),
			Effect.timeout("10 seconds"),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
			Effect.map(String),
		)
	/** The redirected script and the worker's fetch: both blocked with blocking on, both loaded paused. */
	const others = (on: boolean) =>
		Effect.gen(function* () {
			const want = on ? "failed" : "loaded"
			// Chromium's path rule is script-only. A fetch of the very same URL must still succeed.
			if (site()?.counted) {
				const script = yield* tracker("the script on the page's own host", "barkTyped")
				if (script !== want) return yield* Effect.die(`Unexpected script result ${String(script)}`)
				const fetched = yield* blocking.run(
					`fetch("${CHECK_BLOCKING.typed}").then(r => r.ok)`,
					"await",
				)
				if (fetched !== true) return yield* Effect.die("A script rule blocked a fetch")
			}
			const redirected = yield* tracker("the redirected tracker", "barkRedirect")
			if (redirected !== want)
				return yield* Effect.die(
					`A script redirected to the tracker ${String(redirected)}, not ${want}`,
				)
			const fetched = yield* worker("the Service Worker's fetch")
			if (fetched.startsWith("none"))
				return yield* Effect.die(`The blocking page's Service Worker did not register: ${fetched}`)
			if (fetched !== want)
				return yield* Effect.die(`The Service Worker's fetch of the tracker ${fetched}, not ${want}`)
		})
	if ((yield* tracker("the blocked tracker")) !== "failed")
		return yield* Effect.die("The tracker loaded with blocking on")
	yield* others(true)
	console.log("A redirect to the tracker and a Service Worker's fetch of it were blocked too")
	yield* pageIs("On")
	console.log("Hiding, scriptlets and procedural rules applied to the page")
	if (site()?.counted === true) yield* until("the count", () => (site()?.blocked ?? 0) >= 1)
	console.log("The tracker was blocked, and the site's controls say", JSON.stringify(site()))

	// The page's document before the toggle is marked, so only the reloaded page's answer counts.
	const toggle = Effect.andThen(
		blocking.run(
			`window.barkTracker="before";window.barkRedirect="before";window.barkWorker="waiting";window.barkPage=undefined`,
		),
		Effect.sync(() => browser.run({ _tag: "ToggleSiteBlocking" })),
	)
	yield* toggle
	yield* until("blocking to pause", () => site()?.on === false)
	if ((yield* tracker("the tracker with blocking paused")) !== "loaded")
		return yield* Effect.die("The tracker did not load with blocking paused on the site")
	yield* others(false)
	yield* pageIs("Paused")
	console.log("With blocking paused on the site, the tracker loaded and the page's rules did not apply")

	// From another site, redirected to the paused one: its document runs no blocking scripts either.
	const hop = new URL(CHECK_BLOCKING.hop, page.url())
	yield* blocking.run(`window.barkPage=undefined`)
	blocking.load(hop.href)
	yield* until(
		"the redirect back to the paused site",
		() => blocking.url() === url && !blocking.isLoading(),
	)
	if ((yield* tracker("the tracker after the redirect")) !== "loaded")
		return yield* Effect.die("The tracker did not load on the paused site reached by a redirect")
	yield* pageIs("Paused")
	console.log("A redirect from another site to the paused one gave its page no blocking scripts")

	yield* toggle
	yield* until("blocking to resume", () => site()?.on === true)
	if ((yield* tracker("the tracker blocked again")) !== "failed")
		return yield* Effect.die("The tracker loaded after blocking resumed on the site")
	yield* others(true)
	yield* pageIs("On")
	browser.run(ShellCommand.cases.CloseTab.make({ id }))
	browser.run(ShellCommand.cases.SelectTab.make({ id: home }))
	// Gone from the tabs before the next check counts them.
	yield* until(
		"the blocking tab to close, and the check site's tab in front",
		() => !browser.state().tabs.some((each) => each.id === id) && browser.activeTabId() === home,
	)
})

export const checkScrolledDraw = Effect.fn("Trial.checkScrolledDraw")(function* (page: Page) {
	const browser = yield* Browser
	const home = browser.activeTabId()
	if (home === null) return yield* Effect.die("No tab is in front to come back to")
	const until = (what: string, ready: () => boolean) =>
		Effect.sync(ready).pipe(
			Effect.repeat({ schedule: Schedule.spaced(30), until: Boolean }),
			Effect.timeout("10 seconds"),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
		)
	const behind = browser.openTab(new URL(CHECK_LINK.path, page.url()).href, false, "Today")
	yield* until("the tab made behind to load", () => {
		const made = browser.contentsOf(behind)
		return made !== undefined && made.url().endsWith(CHECK_LINK.path) && !made.isLoading()
	})
	const scrolled = browser.contentsOf(behind)
	if (scrolled === undefined || browser.activeTabId() === behind)
		return yield* Effect.die("The tab was not made behind")
	yield* scrolled.run(SCROLLER)
	browser.run(ShellCommand.cases.SelectTab.make({ id: behind }))
	yield* until("the tab made behind to be in front", () => browser.activeTabId() === behind)
	const wrong = yield* scrolledDrawWrong(scrolled, false)
	if (wrong !== undefined) return yield* Effect.die(wrong)
	browser.run(ShellCommand.cases.SelectTab.make({ id: home }))
	browser.run(ShellCommand.cases.CloseTab.make({ id: behind }))
	yield* until(
		"the tab to be gone",
		() => browser.activeTabId() === home && browser.contentsOf(behind) === undefined,
	)
	console.log("A page made behind, pictured twice at once and scrolled, was drawn scrolled")
})

/**
 * The extension's popup hangs just below its pinned button, in each address bar that has the button, and
 * stays in the window (`extension-fixture.ts`). `button` is the button's part in the shell's document as it
 * is now (0 when there is none), and `press` presses a part as a person does, so the UI measures the button
 * as it does for a person's click: a button Rune had no box for put the popup in the window's corner.
 */
export const checkExtensionPopup = Effect.fn("Trial.checkExtensionPopup")(function* (
	button: () => number,
	press: (part: number) => void,
	type: PageKey,
) {
	const engine = yield* Engine
	if (!engine.capabilities.extensions) {
		console.log("Extension popup placement skipped: the browser's engine runs no extensions")
		return
	}
	const browser = yield* Browser
	const until = (what: string, ready: () => boolean, timeout: Duration.Input = "10 seconds") =>
		Effect.sync(ready).pipe(
			Effect.repeat({ schedule: Schedule.spaced(50), until: Boolean }),
			Effect.timeout(timeout),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
		)
	const extension = () =>
		runnableExtensions(browser.state()).find((each) => each.name === POPUP_CHECK_EXTENSION)
	yield* until("the extension to run", () => extension() !== undefined)
	const id = extension()?.id
	if (id === undefined) return yield* Effect.die("The popup fixture went")
	if (extension()?.pinned !== true) browser.run(ShellCommand.cases.ToggleExtensionPinned.make({ id }))
	yield* until("the extension's button", () => extension()?.pinned === true && button() !== 0)
	// What each popup shown since the last press hung from.
	const anchors: Array<Rect> = []
	const stop = browser.onPopup((_session, popup) => {
		if (popup.shown !== undefined) anchors.push(popup.shown.anchor)
	})
	const was = browser.state().addressBar
	const places: ReadonlyArray<AddressBarPlace> = [
		was,
		...(["TopBar", "Sidebar"] as const).filter((p) => p !== was),
	]
	for (const place of places) {
		if (browser.state().addressBar !== place) {
			const before = button()
			browser.run(ShellCommand.cases.SetAddressBar.make({ place }))
			yield* until(`the button in the ${place} address bar`, () => {
				const now = button()
				return browser.state().addressBar === place && now !== 0 && now !== before
			})
			// The bars settle before the button is where a person would press it.
			yield* Effect.sleep(400)
		}
		anchors.length = 0
		press(button())
		yield* until(
			`the popup from the ${place} button`,
			() => browser.extensionPopupBounds() !== undefined,
			"20 seconds",
		)
		const bounds = browser.extensionPopupBounds()
		const anchor = anchors.at(-1)
		const content = browser.window.contentSize()
		console.log(
			`Extension popup in the ${place} address bar: button ${JSON.stringify(anchor)}, popup ${JSON.stringify(bounds)}, window ${content.width}x${content.height}`,
		)
		if (bounds === undefined || anchor === undefined)
			return yield* Effect.die(`The ${place} button's popup did not say where it hangs from`)
		if (anchor.width <= 0 || anchor.height <= 0)
			return yield* Effect.die(
				`The ${place} button was not measured: its popup hung from the window's corner`,
			)
		if (Math.abs(bounds.y - (anchor.y + anchor.height + POPUP_GAP)) > 0.5)
			return yield* Effect.die(`The ${place} button's popup is not just below it`)
		if (bounds.x > anchor.x + anchor.width || bounds.x + bounds.width < anchor.x)
			return yield* Effect.die(`The ${place} button's popup is not under it`)
		if (
			bounds.x < CONTENT_INSET ||
			bounds.y < CONTENT_INSET ||
			bounds.x + bounds.width > content.width - CONTENT_INSET ||
			bounds.y + bounds.height > content.height - CONTENT_INSET
		)
			return yield* Effect.die(`The ${place} button's popup runs out of the window`)
		if (
			content.width - 2 * CONTENT_INSET >= POPUP_CHECK_SIZE.width &&
			bounds.width !== POPUP_CHECK_SIZE.width
		)
			return yield* Effect.die(`The ${place} button's popup is not as wide as its page asks`)
		// Its button again closes it.
		press(button())
		yield* until(`the ${place} popup to close`, () => browser.extensionPopupBounds() === undefined)
	}
	stop()
	if (browser.state().addressBar !== was) browser.run(ShellCommand.cases.SetAddressBar.make({ place: was }))
	browser.run(ShellCommand.cases.ToggleExtensionPinned.make({ id }))
	yield* until("the button to go", () => extension()?.pinned === false)
	console.log("An extension's popup hung below its button, inside the window, in each address bar")
	// Its keys click it too, with no button on screen.
	type("X", 7, "⇧⌘", "x")
	yield* until("the extension's keys to open its popup", () => browser.extensionPopupBounds() !== undefined)
	type("X", 7, "⇧⌘", "x")
	yield* until("its keys to close the popup", () => browser.extensionPopupBounds() === undefined)
	console.log("An extension's own keys opened its popup and closed it")
})

/**
 * An extension's button docks its side panel beside the tabs, and closes it again. The panel is no tab, to
 * Bark or to Chrome: it finds the tab beside it as the active one of its window, and hears of a switch to
 * another, which it says on its button's badge (`extension-fixture.ts`). `url` is the check site's.
 */
export const checkExtensionSidePanel = Effect.fn("Trial.checkExtensionSidePanel")(function* (url: string) {
	const engine = yield* Engine
	if (!engine.capabilities.extensions) {
		console.log("Extension side panel skipped: the browser's engine runs no extensions")
		return
	}
	const browser = yield* Browser
	const extension = () => browser.state().extensions.find((each) => each.name === PANEL_CHECK_EXTENSION)
	const until = (what: string, ready: () => boolean) =>
		Effect.sync(ready).pipe(
			Effect.repeat({ schedule: Schedule.spaced(50), until: Boolean }),
			Effect.timeout("20 seconds"),
			Effect.tapError(() =>
				Effect.sync(() =>
					console.error("Timed out waiting for", what, JSON.stringify(extension()?.badge)),
				),
			),
		)
	const home = browser.activeTabId()
	const count = browser.state().tabs.length
	yield* until("the side panel's extension to run", () =>
		runnableExtensions(browser.state()).some((each) => each.name === PANEL_CHECK_EXTENSION),
	)
	const id = extension()?.id
	if (id === undefined || home === null) return yield* Effect.die("The side panel fixture went")
	const beside = () => extension()?.badge?.text === panelBadge(browser.contentsOf(home)?.url() ?? "")
	yield* clickExtensionButton(browser, id)
	yield* until("the side panel", () => browser.state().sidePanel?.extension === id)
	yield* until("the panel to find the tab beside it", beside)
	if (browser.state().tabs.length !== count) return yield* Effect.die("The side panel became a tab")
	const other = browser.openTab(
		new URL(`${CHECK_LINK.path}#beside-the-side-panel`, url).href,
		true,
		"Today",
	)
	yield* until("the panel to follow a switch to another tab", () => {
		const at = browser.contentsOf(other)?.url() ?? ""
		return at.endsWith("beside-the-side-panel") && extension()?.badge?.text === panelBadge(at)
	})
	browser.run(ShellCommand.cases.CloseTab.make({ id: other }))
	browser.run(ShellCommand.cases.SelectTab.make({ id: home }))
	yield* until("the panel to follow the switch back", () => browser.activeTabId() === home && beside())
	yield* clickExtensionButton(browser, id)
	yield* until("the side panel to close", () => browser.state().sidePanel === null)
	console.log(
		"An extension's button docked its side panel, which followed the tab beside it, and closed it",
	)
})

/**
 * A key typed in the smoke window as a person types it (`testKey`): queued with AppKit, so Bark's
 * shortcuts, the menu bar and the views each meet it on its way to whatever has the keyboard. `key` is
 * what it types, `code` its macOS key code, `modifiers` the ⌘⇧⌥⌃ held, and `unmodified` what it types
 * without them when that differs.
 */
export type PageKey = (key: string, code: number, modifiers?: string, unmodified?: string) => void

/** What a page heard of a key, as the check's listener writes each down: `key code meta shift`. */
const heard = (key: string, code: string, meta: boolean, shift = false) => [key, code, meta, shift].join(" ")

/**
 * A site's own shortcuts reach its page, as in Chrome or Safari: ⌘K (GitHub's command palette), ⌘Enter,
 * ⌘B, `/` and `?`, with `metaKey` and the key it types, once the page has the keyboard. The page gets it
 * by a click, after a switch to another tab and back, and after the palette opens and closes. Bark's own
 * shortcuts (⌘S, ⌘T, ⌥⌘↓) are Bark's, and the page never hears them. Each key goes through AppKit as a
 * person's does, never into the page: a key a script dispatches or one handed to Bark's shortcuts alone
 * (`testShortcut`) cannot show where AppKit sends it.
 *
 * Bark gives a tab it switches to the keyboard itself (`Page.focus`): Chromium's once went to CEF's view
 * around the page, which hands a key to nothing, and a site's shortcuts were dead until the page was
 * clicked. The click here works in a hidden window too. The page and the tabs are left as they were.
 */
export const checkPageKeys = Effect.fn("Trial.checkPageKeys")(function* (
	page: Page,
	click: PageClick,
	type: PageKey,
	editKeysUnchecked: Effect.Effect<string | undefined> = Effect.undefined,
) {
	const browser = yield* Browser
	const home = browser.activeTabId()
	const count = browser.state().tabs.length
	if (home === null || browser.contentsOf(home) !== page)
		return yield* Effect.die("The check site is not the tab in front")
	const until = (what: string, ready: () => boolean) =>
		Effect.sync(ready).pipe(
			Effect.repeat({ schedule: Schedule.spaced(30), until: Boolean }),
			Effect.timeout("10 seconds"),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
		)
	// Every keydown the page hears, before any of its own handlers: what a site's shortcut listens for.
	yield* page.run(
		`(()=>{window.barkCheckKeys=[];if(!window.barkCheckKeysOn){window.barkCheckKeysOn=true;addEventListener("keydown",(e)=>{window.barkCheckKeys.push([e.key,e.code,e.metaKey,e.shiftKey].join(" "))},true)}return true})()`,
	)
	const keys = page
		.run(`window.barkCheckKeys.join("|")`)
		.pipe(Effect.map((said) => (typeof said === "string" && said !== "" ? said.split("|") : [])))
	const clear = page.run("(()=>{window.barkCheckKeys=[];return true})()")
	/** Types `key` until the page hears `expected`: the keyboard may land a frame after what gave it. */
	const reaches = (what: string, expected: string, send: () => void) =>
		clear.pipe(
			Effect.andThen(Effect.sync(send)),
			Effect.andThen(Effect.sleep(150)),
			Effect.andThen(keys),
			Effect.repeat({ until: (said) => said.includes(expected), times: 30 }),
			Effect.flatMap((said) =>
				said.includes(expected)
					? Effect.void
					: Effect.die(
							`The page never heard ${what}: it heard ${said.join(", ") || "nothing"}` +
								` (overlay ${browser.state().overlay?._tag ?? "none"}, page in front ${browser.activeTabId() === home})`,
						),
			),
		)
	const siteKeys = (when: string) =>
		Effect.gen(function* () {
			yield* reaches("⌘K " + when, heard("k", "KeyK", true), () => type("k", 40, "⌘"))
			yield* reaches("⌘Enter " + when, heard("Enter", "Enter", true), () => type("\r", 36, "⌘"))
			yield* reaches("⌘B " + when, heard("b", "KeyB", true), () => type("b", 11, "⌘"))
			yield* reaches("/ " + when, heard("/", "Slash", false), () => type("/", 44))
			yield* reaches("? " + when, heard("?", "Slash", false, true), () => type("?", 44, "⇧", "/"))
		})

	// The page takes the keyboard as a person gives it: a click on it.
	yield* page.run(
		`(()=>{const d=document.createElement("div");d.id="bark-check-keys";d.style.cssText=${JSON.stringify(TARGET)};document.body.appendChild(d);return true})()`,
	)
	click(page, 80, 40)
	yield* siteKeys("after a click on the page")

	// Bark's own shortcut is Bark's: the sidebar goes and comes back, and the page hears neither press.
	const visible = browser.state().sidebarVisible
	yield* clear
	type("s", 1, "⌘")
	yield* until("⌘S to toggle the sidebar", () => browser.state().sidebarVisible !== visible)
	type("s", 1, "⌘")
	yield* until("⌘S to toggle the sidebar back", () => browser.state().sidebarVisible === visible)
	const leaked = (yield* keys).filter((each) => each.startsWith("s KeyS"))
	if (leaked.length > 0) return yield* Effect.die("Bark's ⌘S reached the page too: " + leaked.join(", "))

	// Away to the next tab with ⌥⌘↓ and back with ⌥⌘↑: the page has the keyboard again, as in Chrome. (⌃⇥ is
	// the tab switcher's, which goes where it is when ⌃ is let go: a key typed here lets nothing go.)
	const away = browser.openTab("about:blank", false, "Today")
	yield* until("the tab behind to be listed", () => browser.state().tabs.length === count + 1)
	type("\u{F701}", 125, "⌥⌘")
	yield* until("⌥⌘↓ to switch tabs", () => browser.activeTabId() !== home)
	type("\u{F700}", 126, "⌥⌘")
	yield* until("⌥⌘↑ to switch back", () => browser.activeTabId() === home)
	browser.run(ShellCommand.cases.CloseTab.make({ id: away }))
	yield* until("the other tab to close", () => browser.state().tabs.length === count)
	yield* siteKeys("after switching tabs")

	// The palette opens with ⌘T and closes with Escape: the keyboard goes back to the page.
	type("t", 17, "⌘")
	yield* until("⌘T to open the palette", () => browser.state().overlay !== null)
	type("\u{1b}", 53)
	yield* until("Escape to close the palette", () => browser.state().overlay === null)
	yield* siteKeys("after the palette closed")

	// The Edit menu's keys reach a field on the page: ⌘A selects its text and ⌘C copies it. Neither engine
	// hands a ⌘ key the page left to the menu bar, and both did nothing. The copy is the page's alone: it
	// leaves the clipboard of whoever runs the checks as it was.
	// Neither works in a window that is not key, as a headless run's never is, with Bark never the active app:
	// Chromium's view takes a ⌘ key as typed and gives none back, and the Select All and Copy a WebKit page
	// leaves go to the key window, of which there is none. They go unchecked there (`editKeysUnchecked` says why).
	const unchecked = yield* editKeysUnchecked
	if (unchecked !== undefined) console.log("⌘A and ⌘C went unchecked:", unchecked)
	else {
		yield* page.run(
			`(()=>{const f=document.createElement("input");f.id="bark-check-edit";f.value="bark edit check";f.style.cssText=${JSON.stringify(TARGET)};document.body.appendChild(f);window.barkCheckCopied="";f.addEventListener("copy",(e)=>{e.preventDefault();window.barkCheckCopied=f.value.slice(f.selectionStart,f.selectionEnd)});return true})()`,
		)
		click(page, 80, 40)
		const edited = (what: string, script: string, expected: string, send: () => void) =>
			Effect.sync(send).pipe(
				Effect.andThen(Effect.sleep(150)),
				Effect.andThen(page.run(script)),
				Effect.repeat({ until: (said) => said === expected, times: 30 }),
				Effect.flatMap((said) =>
					said === expected
						? Effect.void
						: Effect.die(
								`${what} did nothing on the page's field: it said ${JSON.stringify(said)}`,
							),
				),
			)
		yield* edited(
			"⌘A",
			`(()=>{const f=document.getElementById("bark-check-edit");return document.activeElement===f?f.value.slice(f.selectionStart,f.selectionEnd):"focus on "+(document.activeElement?.id||document.activeElement?.tagName)+" "+document.hasFocus()})()`,
			"bark edit check",
			() => type("a", 0, "⌘"),
		)
		yield* edited("⌘C", "window.barkCheckCopied", "bark edit check", () => type("c", 8, "⌘"))
		yield* page.run(`(()=>{document.getElementById("bark-check-edit")?.remove();return true})()`)
	}

	yield* page.run(`(()=>{document.getElementById("bark-check-keys")?.remove();return true})()`)
	console.log(
		"⌘K, ⌘Enter, ⌘B, / and ? reached the page clicked, after a tab switch and after the palette;",
		unchecked === undefined ? "⌘A and ⌘C edited its field;" : "",
		"Bark's ⌘S, ⌘T and ⌥⌘↓ stayed Bark's",
	)
})

/**
 * What of `checkPageKeptKeys` a run cannot check, and why: `kept`, a page keeping Bark's keys; `left`, Bark
 * acting on a key the page left. Both need a key window, which a headless run's, with Bark never the
 * active app, is not.
 */
export interface KeptKeysUnchecked {
	readonly kept?: string
	readonly left?: string
}

/**
 * A page's own use of Bark's keys wins, as in Chrome: a page that keeps ⌘F and ⌘P (Google Docs' find, VS
 * Code's quick open) has them, and Bark's find bar stays shut. Bark only acts on a Prefer Websites key the page
 * left alone: without the page's handler, ⌘F opens Bark's find bar. The keys that manage Bark itself are
 * Bark's whatever the page does: ⌘W closes the tab.
 *
 * The check runs in a tab of its own, the check site again, which its ⌘W closes.
 */
export const checkPageKeptKeys = Effect.fn("Trial.checkPageKeptKeys")(function* (
	page: Page,
	click: PageClick,
	type: PageKey,
	unchecked: Effect.Effect<KeptKeysUnchecked> = Effect.succeed({}),
) {
	const skip = yield* unchecked
	const browser = yield* Browser
	const home = browser.activeTabId()
	const count = browser.state().tabs.length
	const until = (what: string, ready: () => boolean) =>
		Effect.sync(ready).pipe(
			Effect.repeat({ schedule: Schedule.spaced(30), until: Boolean }),
			Effect.timeout("10 seconds"),
			Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
		)
	const id = browser.openTab(page.url(), true, "Today")
	yield* until("the kept-keys tab", () => browser.activeTabId() === id)
	const kept = browser.contentsOf(id)
	if (kept === undefined) return yield* Effect.die("The kept-keys tab has no page")
	// Loaded: the check site, not the blank page a new tab starts on.
	yield* until("the kept-keys tab to load", () => kept.url() === page.url() && !kept.isLoading())
	yield* kept
		.run(`document.body!==null`)
		.pipe(
			Effect.repeat({ schedule: Schedule.spaced(50), until: (ready) => ready === true }),
			Effect.timeout("10 seconds"),
		)
	// The page keeps ⌘Z, ⌘F, ⌘P, ⌘W and ⌘Q, as an editor does, and writes down each it kept.
	yield* kept.run(
		`(()=>{window.barkKept=[];window.barkKeeps=true;addEventListener("keydown",(e)=>{if(window.barkKeeps&&e.metaKey&&["f","p","w","q","z"].includes(e.key)){e.preventDefault();window.barkKept.push(e.key)}},true);const d=document.createElement("div");d.style.cssText=${JSON.stringify(TARGET)};document.body.appendChild(d);return true})()`,
	)
	const keptKeys = kept
		.run(`window.barkKept.join("")`)
		.pipe(Effect.map((said) => (typeof said === "string" ? said : "")))
	click(kept, 80, 40)
	yield* Effect.sleep(200)
	const keptUntil = (what: string, key: string, send: () => void) =>
		Effect.sync(send).pipe(
			Effect.andThen(Effect.sleep(150)),
			Effect.andThen(keptKeys),
			Effect.repeat({ until: (said) => said.includes(key), times: 30 }),
			Effect.flatMap((said) =>
				said.includes(key)
					? Effect.void
					: Effect.die(`The page never kept ${what}: it kept “${said}”`),
			),
		)

	if (skip.kept !== undefined) console.log("⌘Z, ⌘F and ⌘P a page keeps went unchecked:", skip.kept)
	else {
		// An editor's Undo must leave the sidebar move alone.
		browser.move(id, "Pinned", 0)
		yield* keptUntil("⌘Z", "z", () => type("z", 6, "⌘"))
		yield* keptUntil("⌘F", "f", () => type("f", 3, "⌘"))
		yield* keptUntil("⌘P", "p", () => type("p", 35, "⌘"))
		// Long enough for a key the page handed back to have reached Bark's menu.
		yield* Effect.sleep(300)
		if (browser.state().tabs.find((tab) => tab.id === id)?.zone !== "Pinned")
			return yield* Effect.die("Bark undid a sidebar move for a ⌘Z the page kept")
		browser.move(id, "Today", 0)
		if (browser.state().overlay !== null)
			return yield* Effect.die("Bark opened its find bar for a ⌘F the page kept")
		console.log("The page kept ⌘Z, ⌘F and ⌘P, and Bark's find bar stayed shut")
	}

	// Left alone, the same key is Bark's.
	if (skip.left !== undefined) console.log("⌘F the page left went unchecked:", skip.left)
	else {
		yield* kept.run(`(()=>{window.barkKeeps=false;return true})()`)
		type("f", 3, "⌘")
		yield* until(
			"⌘F the page left to open Bark's find bar",
			() => browser.state().overlay?._tag === "Find",
		)
		type("\u{1b}", 53)
		yield* until("Escape to close the find bar", () => browser.state().overlay === null)
		console.log("⌘F the page left opened Bark's find bar")
		yield* kept.run(`(()=>{window.barkKeeps=true;window.barkKept=[];return true})()`)
		click(kept, 80, 40)
		yield* Effect.sleep(200)
	}

	// ⌘W, Bark's before the page, closes the tab though the page would keep it. (⌘Q goes to the menu the same
	// way, but a smoke run has no quit to hold: it would end the run.)
	type("w", 13, "⌘")
	yield* until("⌘W to close the tab", () => browser.state().tabs.length === count)
	if (home !== null && browser.activeTabId() !== home)
		browser.run(ShellCommand.cases.SelectTab.make({ id: home }))
	yield* until("the check site to be in front again", () => browser.activeTabId() === home)
	console.log(
		skip.kept === undefined ? "A page that kept ⌘F and ⌘P had them and Bark's find bar stayed shut;" : "",
		skip.left === undefined ? "left alone ⌘F was Bark's;" : "",
		"⌘W stayed Bark's",
	)
})

/** How many menus have opened in the run, whether Bark is the active app, and the last menu's items (`testMenus`). */
export interface MenusOpened {
	readonly count: number
	readonly active: boolean
	readonly items: ReadonlyArray<string>
}

/** What the run's menus have done, once the next to open is told to pick the item titled `pick`, if any. */
export type Menus = (pick?: string) => Effect.Effect<MenusOpened>

/**
 * A click on a Chromium page as agent control sends one, through the page's DevTools: Chromium's view
 * drops AppKit's in a window that is not key, as a headless run's is with Bark never the active app.
 */
const clickInside = Effect.fn("Trial.clickInside")(function* (
	page: Page,
	x: number,
	y: number,
	button: "left" | "right",
) {
	if (Option.isNone(page.devTools)) return yield* Effect.die("The page has no DevTools to press it with")
	const client = page.devTools.value
	yield* client.attach
	yield* Effect.forEach(["mouseMoved", "mousePressed", "mouseReleased"] as const, (type) =>
		client.send("Input.dispatchMouseEvent", {
			type,
			x,
			y,
			...(type !== "mouseMoved" && { button, clickCount: 1 }),
		}),
	)
	client.detach()
}, Effect.orDie)

/** Right-clicks a page at a point until a menu opens, and says what the menu had. */
const menuAt = Effect.fn("Trial.menuAt")(function* (
	page: Page,
	click: PageClick,
	menus: Menus,
	inside: boolean,
	pick?: string,
) {
	const before = yield* menus(pick)
	if (inside) yield* clickInside(page, 80, 40, "right")
	else click(page, 80, 40, { right: true })
	const after = yield* menus().pipe(
		Effect.delay("50 millis"),
		Effect.repeat({ until: (now) => now.count > before.count, times: 100 }),
	)
	if (after.count === before.count) return yield* Effect.die("A right-click on the page opened no menu")
	return after.items
})

/** What a link's menu has for the places only Bark has, whichever engine draws the page. */
const LINK_ITEMS = ["Open Link in New Tab", "Open Link in Split View", "Open Link in Little Arc"]

/** Fills what is right-clicked (`TARGET`). */
const FILLED = "width:160px;height:80px;border:0"
/** A frame of the site's own with nothing in it to right-click but itself. */
const EMPTY_FRAME = `<iframe style="${FILLED}" src="/" onload="this.contentDocument.body.textContent='';window.barkFrameReady=true"></iframe>`
const FRAME_READY = "window.barkFrameReady"

const FIELD_ITEMS = [
	"Emoji & Symbols",
	"Undo",
	"Redo",
	"Cut",
	"Copy",
	"Paste",
	"Paste and Match Style",
	"Select All",
	"Writing Direction",
	"Default",
	"Left to Right",
	"Right to Left",
	"Inspect",
]
const ADD_TO_DICTIONARY = "Add to Dictionary"
/** What a misspelled word's menu has after the words suggested for it, which are the Mac's to choose. */
const MISSPELLED_ITEMS = [
	ADD_TO_DICTIONARY,
	"Search Google for “Wrongg”",
	"Look Up “Wrongg”",
	"Undo",
	"Redo",
	"Cut",
	"Copy",
	"Paste",
	"Inspect",
	"Speech",
	"Start Speaking",
	"Stop Speaking",
]

/**
 * What Chromium's menu has in Bark, over each thing a page has. Any other row fails the check: Chrome's
 * rows that lean on its own window do nothing here, and its Image Search crashed the browser, so one a new
 * Chromium brings is tried, then named here or taken out (`UNUSABLE` in `bark-chromium`'s `macos.rs`).
 */
const CHROMIUM_MENUS: ReadonlyArray<{
	readonly over: string
	readonly html: string
	readonly items: ReadonlyArray<string>
	/** Whether what is there is selected first. */
	readonly selected?: boolean
	/** The page's script that says it is there to be right-clicked, when it is not as soon as it is put in. */
	readonly ready?: string
}> = [
	{
		over: "nothing",
		html: "",
		items: ["Back", "Forward", "Reload", "Save As…", "Print…", "View Page Source", "Inspect"],
	},
	{
		over: "a picture",
		html: `<img width=160 height=80 src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">`,
		items: ["Open Image in New Tab", "Save Image As…", "Copy Image", "Copy Image Address", "Inspect"],
	},
	{
		over: "a frame",
		html: EMPTY_FRAME,
		ready: FRAME_READY,
		items: [
			"Back",
			"Forward",
			"Reload",
			"Save As…",
			"Print…",
			"View Page Source",
			"View Frame Source",
			"Reload Frame",
			"Inspect",
		],
	},
	{
		over: "a frame with no address",
		html: `<iframe style="${FILLED}" srcdoc=""></iframe>`,
		items: [
			"Back",
			"Forward",
			"Reload",
			"Save As…",
			"Print…",
			"View Page Source",
			"Reload Frame",
			"Inspect",
		],
	},
	{
		over: "selected words",
		html: `<span style="font-size:60px">Barks</span>`,
		selected: true,
		items: [
			"Look Up “Barks”",
			"Copy",
			"Copy Link to Highlight",
			"Search Google for “Barks”",
			"Print…",
			"Inspect",
			"Speech",
			"Start Speaking",
			"Stop Speaking",
		],
	},
	{
		over: "a text field",
		html: `<input style="${FILLED}">`,
		items: FIELD_ITEMS,
	},
	{
		over: "a password field",
		html: `<form><input type="password" autocomplete="current-password" style="${FILLED}"></form>`,
		items: FIELD_ITEMS,
	},
	{
		over: "a video",
		html: `<video controls style="${FILLED}" src="/none.mp4"></video>`,
		// Blink picks a video's address in a task after it is put in, and until then its menu is the page's own
		// (`ContextMenuController::ShowContextMenu` asks for `AbsoluteMediaURL`).
		ready: `document.querySelector("#bark-menu video").currentSrc!==""`,
		items: [
			"Loop",
			"Show All Controls",
			"Open Video in New Tab",
			"Save Video Frame As…",
			"Save Video As…",
			"Copy Video Frame",
			"Copy Video Address",
			"Picture in Picture",
			"Inspect",
		],
	},
	{
		over: "a link",
		html: `<a href="/" style="display:block;${FILLED}"></a>`,
		items: [...LINK_ITEMS, "Save Link As…", "Copy Link Address", "Inspect"],
	},
]

/** Chromium's menus have the rows that work in Bark and no others, and View Page Source opens the source. */
const checkChromiumMenus = Effect.fn("Trial.checkChromiumMenus")(function* (
	page: Page,
	click: PageClick,
	menus: Menus,
) {
	const browser = yield* Browser
	const home = browser.activeTabId()
	if (home === null) return yield* Effect.die("The check site is not the tab in front")
	/** Puts `html` where a right-click lands, whole, while `use` runs, once `ready` says it is there. */
	const over = <A, E>(html: string, selected: boolean, use: Effect.Effect<A, E>, ready?: string) =>
		Effect.gen(function* () {
			yield* page.run(
				`(()=>{window.barkFrameReady=false;const d=document.createElement("div");d.id="bark-menu";d.style.cssText=${JSON.stringify(TARGET)};d.innerHTML=${JSON.stringify(html)};document.body.append(d);if(${selected})getSelection().selectAllChildren(d);return true})()`,
			)
			if (ready !== undefined) {
				const there = yield* page
					.run(ready)
					.pipe(
						Effect.delay("50 millis"),
						Effect.repeat({ until: (now) => now === true, times: 100 }),
					)
				if (there !== true) return yield* Effect.die(`What to right-click never came: ${ready}`)
			}
			const used = yield* use
			yield* page.run(`document.getElementById("bark-menu").remove(),true`)
			return used
		})
	for (const menu of CHROMIUM_MENUS) {
		const shown = yield* over(
			menu.html,
			menu.selected === true,
			menuAt(page, click, menus, true),
			menu.ready,
		)
		if (shown.join() !== menu.items.join())
			return yield* Effect.die(
				`The menu over ${menu.over} had other rows than Bark knows: ${shown.join(", ")}`,
			)
	}
	// A word is checked once it is typed, and a moment after, so the menu is asked for until it is. The field is
	// clicked, not focused by a script: in one no person focused, Chromium drops a check still under way as the
	// selection moves (`IdleSpellCheckController::RespondToChangedSelection`), which a right-click does, and
	// never asks again.
	yield* over(
		`<textarea spellcheck="true" style="${FILLED};font-size:60px"></textarea>`,
		false,
		Effect.gen(function* () {
			yield* clickInside(page, 80, 40, "left")
			const typed = yield* page.run(
				`document.activeElement===document.querySelector("#bark-menu textarea")&&document.execCommand("insertText",false,"Wrongg ")`,
			)
			if (typed !== true)
				return yield* Effect.die("A click on a text field did not focus it to type in")
			const checked = yield* menuAt(page, click, menus, true).pipe(
				Effect.delay("200 millis"),
				Effect.repeat({ until: (rows) => rows.includes(ADD_TO_DICTIONARY), times: 20 }),
			)
			const at = checked.indexOf(ADD_TO_DICTIONARY)
			const [suggested] = checked
			if (suggested === undefined || at < 1 || checked.slice(at).join() !== MISSPELLED_ITEMS.join())
				return yield* Effect.die(
					`The menu over a misspelled word had other rows than Bark knows: ${checked.join(", ")}`,
				)
			yield* menuAt(page, click, menus, true, suggested)
			const written = yield* page
				.run(`document.querySelector("#bark-menu textarea").value`)
				.pipe(
					Effect.delay("50 millis"),
					Effect.repeat({ until: (value) => value === `${suggested} `, times: 100 }),
				)
			if (written !== `${suggested} `)
				return yield* Effect.die(`The word suggested was not written: ${String(written)}`)
		}),
	)
	const waitFor = (ready: () => boolean) =>
		Effect.sync(ready).pipe(Effect.delay("50 millis"), Effect.repeat({ until: Boolean, times: 100 }))
	const source = () =>
		browser.state().tabs.find((tab) => tab.id !== home && tab.id === browser.activeTabId())
	const sourcePage = () => {
		const tab = source()
		return tab === undefined ? undefined : browser.contentsOf(tab.id)
	}
	for (const [row, html, ready] of [
		["View Page Source", "", undefined],
		["View Frame Source", EMPTY_FRAME, FRAME_READY],
	] as const) {
		yield* over(html, false, menuAt(page, click, menus, true, row), ready)
		yield* waitFor(() => sourcePage()?.isLoading() === false)
		const opened = source()
		const shown = sourcePage()
		if (opened === undefined || shown === undefined) return yield* Effect.die(`${row} opened nothing`)
		// Chromium gives a source page the address of the page itself: only what it draws, a line to each row, says.
		if ((yield* shown.run(`document.querySelector(".line-number") !== null`)) !== true)
			return yield* Effect.die(`${row} opened a page that is not a source`)
		browser.run(ShellCommand.cases.CloseTab.make({ id: opened.id }))
		yield* waitFor(() => browser.activeTabId() === home && source() === undefined)
	}
})

/**
 * A right-click on a page opens the page's menu (Back, Reload, Copy, Inspect), as in Chrome or Safari, in
 * either engine. The host shuts each menu as it opens and counts it (`testMenus`), which `menus` reads.
 * `inside` presses the page through its DevTools rather than AppKit (`clickInside`).
 */
export const checkPageMenu = Effect.fn("Trial.checkPageMenu")(function* (
	page: Page,
	click: PageClick,
	menus: Menus,
	inside: boolean,
) {
	if (inside) yield* checkChromiumMenus(page, click, menus)
	else yield* menuAt(page, click, menus, inside)
	console.log("A right-click on the page opened its menu")
	// A tab's, as its row's right-click asks for it (`RightClickedTab`): Bark's own menu, over the window.
	const browser = yield* Browser
	const tab = browser.activeTabId()
	if (tab === null) return yield* Effect.die("The check site is not the tab in front")
	browser.run(ShellCommand.cases.ShowTabMenu.make({ id: tab, x: 40, y: 120 }))
	const shown = yield* Effect.sync(() => browser.state().overlay?._tag === "Menu").pipe(
		Effect.delay("50 millis"),
		Effect.repeat({ until: Boolean, times: 100 }),
	)
	if (!shown) return yield* Effect.die("A tab's right-click menu never opened")
	browser.run(ShellCommand.cases.CloseOverlay.make({}))
	const closed = yield* Effect.sync(() => browser.state().overlay === null).pipe(
		Effect.delay("50 millis"),
		Effect.repeat({ until: Boolean, times: 100 }),
	)
	if (!closed) return yield* Effect.die("A tab's right-click menu never closed")
	console.log("A right-click on a tab opened the tab's menu")
})

/**
 * A right-click on a link offers Split View and a Little Arc beside a new tab, in either engine, and the
 * split it opens is the page's own with the link beside it.
 */
export const checkLinkMenu = Effect.fn("Trial.checkLinkMenu")(function* (
	page: Page,
	click: PageClick,
	menus: Menus,
	inside: boolean,
) {
	const browser = yield* Browser
	const home = browser.activeTabId()
	if (home === null) return yield* Effect.die("The check site is not the tab in front")
	const link = new URL(CHECK_LINK.path, page.url()).href
	yield* page.run(
		`(()=>{const a=document.createElement("a");a.id="bark-link-menu";a.href=${JSON.stringify(link)};a.style.cssText=${JSON.stringify(TARGET)};document.body.append(a);return true})()`,
	)
	const items = yield* menuAt(page, click, menus, inside, "Open Link in Split View")
	const missing = LINK_ITEMS.filter((item) => !items.includes(item))
	if (missing.length > 0)
		return yield* Effect.die(`A link's menu had no ${missing.join(", ")}: ${items.join(", ")}`)
	const beside = () => browser.state().tabs.find((tab) => tab.url === link)
	yield* Effect.sync(() => beside() !== undefined).pipe(
		Effect.delay("50 millis"),
		Effect.repeat({ until: Boolean, times: 100 }),
	)
	const opened = beside()
	const split = browser.state().splits.find((each) => opened !== undefined && each.tabs.includes(opened.id))
	if (opened === undefined || split === undefined || !split.tabs.includes(home))
		return yield* Effect.die("Open Link in Split View did not open the link beside its page")
	browser.run(ShellCommand.cases.CloseTab.make({ id: opened.id }))
	yield* Effect.sync(() => browser.activeTabId() === home && beside() === undefined).pipe(
		Effect.delay("50 millis"),
		Effect.repeat({ until: Boolean, times: 100 }),
	)
	yield* page.run(`document.getElementById("bark-link-menu").remove(),true`)
	console.log("A link's menu opened it in Split View, beside its page, and offered a Little Arc")
})

/** Picks a mod's command, `item`, in the page's own menu, where it is under Bark mods in either engine. */
export const pickModItem = Effect.fn("Trial.pickModItem")(function* (
	page: Page,
	click: PageClick,
	menus: Menus,
	inside: boolean,
	item: string,
) {
	const items = yield* menuAt(page, click, menus, inside, item)
	if (!items.includes("Bark mods") || !items.includes(item))
		return yield* Effect.die(`The page's menu had no ${item} under Bark mods: ${items.join(", ")}`)
	console.log("A mod's command was in the page's menu, under Bark mods")
})
