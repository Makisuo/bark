/**
 * What a page asks of its browser that browsers often get wrong and Bark's trial did not yet check
 * (`tests/page-features.tsv`): a file input's upload, the camera, notifications, and a page that
 * asks before it is left. Each runs on the check site's page in either engine, headless or hidden as in a
 * shown one, and leaves the window as it found it.
 */
import { randomUUID } from "node:crypto"
import { rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Option, Schedule, Schema } from "effect"
import type { DevTools, DevToolsMethod, DevToolsParams, Page } from "@bark/engine"
import { ShellCommand } from "@bark/protocol"
import { Browser } from "../../browser.ts"
import { headless } from "../../env.ts"
import { CHECK_BEACON, CHECK_UPLOAD } from "./check.ts"

/** Runs `code` in `page` until it gives `true`, for ten seconds at most. */
const inPage = (what: string, page: Page, code: string) =>
	page.run(code).pipe(
		Effect.repeat({ schedule: Schedule.spaced(40), until: (value) => value === true }),
		Effect.timeout("10 seconds"),
		Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
	)

/** A page's promise, settled: to a value, or failed with what it said. */
const Settled = Schema.fromJsonString(
	Schema.Union([Schema.Struct({ value: Schema.Unknown }), Schema.Struct({ error: Schema.String })]),
)

/**
 * What a promise the page makes of `code` settles to, waited for in the page: a script's promise is not
 * awaited by every engine (Chromium's, without a gesture). Run as a person's press when `gesture`.
 */
const settled = (page: Page, code: string, gesture = false) =>
	Effect.gen(function* () {
		yield* page.run(
			`(()=>{window.barkCheckSettled=undefined;Promise.resolve().then(()=>${code}).then((value)=>{window.barkCheckSettled={value}},(error)=>{window.barkCheckSettled={error:String(error)}});return true})()`,
			gesture,
		)
		yield* inPage("the page's promise to settle", page, "window.barkCheckSettled!==undefined")
		const result = yield* page.run(
			"(()=>{const r=window.barkCheckSettled;delete window.barkCheckSettled;return JSON.stringify(r)})()",
		)
		// BOUNDARY: what the page's promise settled to, as JSON the page wrote.
		const outcome = Schema.decodeUnknownOption(Settled)(result)
		if (Option.isSome(outcome) && "value" in outcome.value) return outcome.value.value
		return yield* Effect.die(`The page's promise failed: ${String(result)}`)
	})

/** Waits for the browser to be `ready`, for ten seconds at most. */
const until = (what: string, ready: () => boolean, timeoutMs = 10_000) =>
	Effect.sync(ready).pipe(
		Effect.repeat({ schedule: Schedule.spaced(30), until: Boolean }),
		Effect.timeout(timeoutMs),
		Effect.tapError(() => Effect.sync(() => console.error("Timed out waiting for", what))),
	)

/**
 * A file chosen for a page's `<input type=file>` reaches the page, which reads it and uploads it to the
 * check site in a form. It is chosen as agent control chooses one (`DOM.setFileInputFiles`): Chromium
 * sets it on the input, and WebKit clicks the input and answers the panel it opens
 * (`runOpenPanelWith` in `Popups.swift`) with it. The panel itself needs a person.
 */
export const checkFileUpload = Effect.fn("Trial.checkFileUpload")(function* (page: Page) {
	if (Option.isNone(page.devTools)) return yield* Effect.die("Nothing can choose a file for the page")
	const client = page.devTools.value
	const name = `bark-upload-${randomUUID().slice(0, 8)}.txt`
	const path = join(tmpdir(), name)
	const content = "Bark engine check upload\n"
	writeFileSync(path, content)
	yield* chooseAndUpload(page, client, name, path, content).pipe(
		Effect.ensuring(Effect.sync(() => rmSync(path, { force: true }))),
	)
	console.log("A file chosen for the page's file input was read by the page and uploaded whole")
})

const chooseAndUpload = Effect.fnUntraced(function* (
	page: Page,
	client: DevTools,
	name: string,
	path: string,
	content: string,
) {
	const send = <M extends DevToolsMethod>(method: M, params: DevToolsParams<M>) =>
		client.send(method, params).pipe(
			Effect.mapError((error) => new Error(`${method} failed: ${error.message}`)),
			Effect.orDie,
		)
	yield* page.run(
		`(()=>{const i=document.createElement("input");i.type="file";i.id="bark-check-upload";i.addEventListener("change",()=>{const f=i.files[0];f&&f.text().then((text)=>{window.barkCheckUpload={name:f.name,text}})});document.body.appendChild(i);return true})()`,
	)
	yield* Effect.acquireUseRelease(
		client.attach.pipe(Effect.orDie),
		() =>
			Effect.gen(function* () {
				// In an isolated world, as agent control finds an element (`control/pages.ts`): WebKit clicks
				// the input in that world.
				const { frameTree } = yield* send("Page.getFrameTree", {})
				const world = yield* send("Page.createIsolatedWorld", {
					frameId: frameTree.frame.id,
					worldName: "bark-check",
				})
				const input = yield* send("Runtime.evaluate", {
					expression: `document.getElementById("bark-check-upload")`,
					contextId: world.executionContextId,
					returnByValue: false,
				})
				const objectId = input.result.objectId
				if (objectId === undefined) return yield* Effect.die("The page's file input was not found")
				yield* send("DOM.setFileInputFiles", { objectId, files: [path] })
				yield* send("Runtime.releaseObject", { objectId })
			}),
		() => Effect.sync(() => client.detach()),
	)
	yield* inPage(
		"the page to read the chosen file",
		page,
		`window.barkCheckUpload?.name===${JSON.stringify(name)}&&window.barkCheckUpload.text===${JSON.stringify(content)}`,
	)
	const received = yield* settled(
		page,
		`(()=>{const form=new FormData();form.append("file",document.getElementById("bark-check-upload").files[0]);return fetch(${JSON.stringify(CHECK_UPLOAD)},{method:"POST",body:form}).then((r)=>r.text())})()`,
	)
	if (received !== `${name}\n${content}`)
		return yield* Effect.die("The check site was sent " + JSON.stringify(received))
	yield* page.run(
		`document.getElementById("bark-check-upload").remove();delete window.barkCheckUpload;true`,
	)
})

/**
 * A page's own Print button (`window.print()`) prints the frame that asks and not the page around it, as a
 * receipt in a frame of its own does, and its script goes on once that is over. A headless run prints to a
 * file in place of the panel; `printed` is the text of it.
 */
export const checkPrint = Effect.fn("Trial.checkPrint")(function* (
	page: Page,
	printed: Effect.Effect<string | undefined>,
) {
	if (!headless) return console.log("Printing was not checked: a window shown asks where to print")
	yield* page.run(
		`(()=>{const f=document.createElement("iframe");f.id="bark-check-print";f.srcdoc="<p>Bark check receipt</p>";f.onload=()=>setTimeout(()=>{f.contentWindow.print();window.barkCheckPrinted=true},0);document.body.append(f);return true})()`,
		true,
	)
	yield* inPage("the page to go on after printing", page, "window.barkCheckPrinted===true")
	const text = (yield* printed)?.trim()
	if (text !== "Bark check receipt")
		return yield* Effect.die("A frame asking to print printed " + JSON.stringify(text))
	// One that asks again whenever it is answered is stopped, as one that keeps alerting is: the last prints nothing.
	yield* page.run(
		`(()=>{window.barkCheckPrinted=false;const w=document.getElementById("bark-check-print").contentWindow;setTimeout(()=>{for(let n=1;n<=6;n++){w.document.body.textContent="Again "+n;w.print()}window.barkCheckPrinted=true},0);return true})()`,
		true,
	)
	yield* inPage("the page to go on after asking again and again", page, "window.barkCheckPrinted===true")
	const last = (yield* printed)?.trim()
	// The burst is three, the print before among them when it ended just now.
	if (last !== "Again 2" && last !== "Again 3")
		return yield* Effect.die("A page that kept asking to print last printed " + JSON.stringify(last))
	yield* page.run(
		`document.getElementById("bark-check-print").remove();delete window.barkCheckPrinted;true`,
	)
	console.log(
		"A page's own Print button printed the frame that asked, and one that kept asking was stopped",
	)
})

/**
 * `getUserMedia` asks before the page has the camera, in Bark's own prompt over the page, and a refusal
 * reaches the page as one (`NotAllowedError`). The smoke build says why it wants the camera as Bark.app
 * does (`apps/ui/native/rune/Info.plist`), and runs as its own app (`OwnApp.swift`), so the prompt is
 * Bark's to show. A Mac with no camera refuses before anything asks, as Chrome and Safari do, and that is
 * said. Then notifications: Chromium's page is asked about in the same prompt, and what is decided in the
 * site controls after reaches it at once; WebKit's is refused and asks nothing, as Bark shows none of its
 * notifications (`tests/page-features.tsv`). None is shown here: it would be the person's own Mac that shows it.
 */
export const checkPermissionPrompts = Effect.fn("Trial.checkPermissionPrompts")(function* (page: Page) {
	const browser = yield* Browser
	const heading = yield* page.run("document.querySelector('h1').textContent")
	const cameras = yield* settled(
		page,
		`navigator.mediaDevices?navigator.mediaDevices.enumerateDevices().then((d)=>d.filter((each)=>each.kind==="videoinput").length):-1`,
	)
	// As a person's press asks: a page asks for the camera from a click.
	yield* page.run(
		`(()=>{window.barkCheckMedia=null;navigator.mediaDevices.getUserMedia({video:true}).then((s)=>{s.getTracks().forEach((t)=>t.stop());window.barkCheckMedia="granted"},(e)=>{window.barkCheckMedia=e.name});return true})()`,
		true,
	)
	const camera = () => browser.state().prompt?.permissions.includes("Camera") === true
	// Asked about in Bark's prompt, or refused before anything asked.
	const heard = yield* page.run("window.barkCheckMedia").pipe(
		Effect.repeat({
			schedule: Schedule.spaced(40),
			until: (said) => camera() || (typeof said === "string" && said !== ""),
		}),
		Effect.timeout("10 seconds"),
		// Neither asked nor answered: judged below.
		Effect.orElseSucceed(() => undefined),
	)
	// A headless run answers macOS itself (`Headless.swift`); a hidden window's leaves it to the person.
	const macAsks = !headless && process.env.BARK_WINDOW === "hidden"
	const prompt = browser.state().prompt
	if (prompt && camera()) {
		browser.run(ShellCommand.cases.AnswerPermissionPrompt.make({ id: prompt.id, answer: "Dismiss" }))
		yield* until("the camera's prompt to go", () => browser.state().prompt === null)
		yield* inPage("the page to hear it was refused", page, `window.barkCheckMedia==="NotAllowedError"`)
		console.log("A page asking for the camera was asked about in Bark's prompt, and refused")
	}
	// With no camera Chromium says NotFoundError; WebKit says OverconstrainedError, finding no device that
	// meets its default size.
	else if (cameras === 0 && (heard === "NotFoundError" || heard === "OverconstrainedError"))
		console.log(`This Mac has no camera: the page was refused it (${heard}) before anything asked`)
	// WebKit asks macOS before Bark's delegate (`requestMediaCapturePermissionFor`), and macOS the person,
	// until when the page hears nothing.
	else if (heading === "WebKit" && macAsks && heard === undefined)
		console.log("macOS asks the person about the camera first, so WebKit's prompt is not checked")
	else
		return yield* Effect.die(
			`The camera was never asked about: ${String(cameras)} cameras, the page heard ${String(heard)}`,
		)
	yield* page.run("delete window.barkCheckMedia;true")

	if (heading === "Chromium") return yield* askToNotify(page)
	const answer = yield* settled(
		page,
		`typeof Notification==="undefined"?"absent":Notification.requestPermission()`,
		true,
	).pipe(
		Effect.timeout("5 seconds"),
		Effect.tapError(() =>
			Effect.sync(() => console.error("Notification.requestPermission never answered")),
		),
	)
	// It is refused, or has no Notification.
	if (!["denied", "absent"].includes(String(answer)) || browser.state().prompt !== null)
		return yield* Effect.die(
			`Notifications answered ${String(answer)} with ${JSON.stringify(browser.state().prompt)}`,
		)
	console.log("Notification.requestPermission answered", answer, "and asked nothing")
})

const askToNotify = Effect.fnUntraced(function* (page: Page) {
	const browser = yield* Browser
	yield* page.run(
		`(()=>{window.barkCheckNotify=null;Notification.requestPermission().then((said)=>{window.barkCheckNotify=said});return true})()`,
		true,
	)
	const asked = () => browser.state().prompt?.permissions.includes("Notifications") === true
	yield* until("the notifications' prompt", asked)
	const prompt = browser.state().prompt
	if (prompt === null) return yield* Effect.die("The notifications' prompt went before it was answered")
	browser.run(ShellCommand.cases.AnswerPermissionPrompt.make({ id: prompt.id, answer: "Allow" }))
	yield* inPage(
		"the page to hear it may show notifications",
		page,
		`window.barkCheckNotify==="granted"&&Notification.permission==="granted"`,
	)
	const set = (setting: "Ask" | "Block") =>
		browser.run(ShellCommand.cases.SetSitePermission.make({ permission: "Notifications", setting }))
	set("Block")
	yield* inPage("the page to be blocked", page, `Notification.permission==="denied"`)
	set("Ask")
	yield* inPage("the page to have to ask again", page, `Notification.permission==="default"`)
	yield* page.run("delete window.barkCheckNotify;true")
	console.log(
		"A page asking to show notifications was asked about, and followed the site controls from then on",
	)
})

/** How long Chrome's picker is given to refuse the page, or take the browser down, before it counts as open. */
const PICKER_MS = 3_000

/**
 * `getDisplayMedia` opens Chrome's own picker of screens, windows and tabs, which waits for the person: the
 * page hears nothing until then, and the page going takes the picker with it. Only on CI: the picker lists
 * the windows, for which macOS may ask the person at the Mac to let Bark record the screen.
 */
export const checkScreenSharing = Effect.fn("Trial.checkScreenSharing")(function* (page: Page) {
	if (!process.env.CI)
		return console.log("Screen sharing was not checked: macOS may ask the person here about it")
	yield* page.run(
		`(()=>{window.barkCheckScreen="waiting";navigator.mediaDevices.getDisplayMedia({video:true}).then((s)=>{s.getTracks().forEach((t)=>t.stop());window.barkCheckScreen="shared"},(e)=>{window.barkCheckScreen=e.name+": "+e.message});return true})()`,
		true,
	)
	yield* Effect.sleep(PICKER_MS)
	const heard = yield* page.run("window.barkCheckScreen")
	if (heard !== "waiting") return yield* Effect.die(`Asking to share the screen gave ${String(heard)}`)
	page.reload()
	yield* inPage(
		"the page to load again under the picker",
		page,
		`window.barkCheckScreen===undefined&&document.readyState==="complete"`,
	)
	console.log("A page asking to share the screen was left to Chrome's picker, which went with the page")
})

/**
 * A page that asks before it is left (`beforeunload`) has its handler run as its tab closes. The page tells
 * the check site its handler ran (`CHECK_BEACON`). Chromium's page asks Bark's "Leave this site?", which a
 * smoke run's stand-in desktop answers with its cancel button, Stay (`macos/platform.ts`): the tab stays
 * past the deadline that closes a page that never answers (`UNLOAD_DEADLINE_MS`). Once the page no longer
 * asks, its tab closes.
 */
export const checkLeavePage = Effect.fn("Trial.checkLeavePage")(function* (page: Page) {
	const browser = yield* Browser
	const home = browser.activeTabId()
	const count = browser.state().tabs.length
	const token = randomUUID().slice(0, 8)
	const leaving = browser.openTab(new URL("/", page.url()).href, true, "Today")
	const leaver = browser.contentsOf(leaving)
	if (!leaver) return yield* Effect.die("The tab to leave has no page")
	yield* inPage(
		"the page to leave",
		leaver,
		`document.readyState==="complete"&&!!document.querySelector("h1")`,
	)
	// A page asks only once a person has touched it, as Chrome and Safari require. It asks until told not to.
	yield* leaver.run(
		`(()=>{addEventListener("beforeunload",(e)=>{navigator.sendBeacon(${JSON.stringify(`${CHECK_BEACON}?${token}`)});if(!window.barkMayLeave){e.preventDefault();e.returnValue=""}});return true})()`,
		true,
	)
	const open = () => browser.state().tabs.some((each) => each.id === leaving)
	/** Whether the check site heard the page's handler: its beacon may come a moment after the page goes. */
	const heard = settled(page, `fetch(${JSON.stringify(CHECK_BEACON)}).then((r)=>r.text())`).pipe(
		Effect.map((said) => typeof said === "string" && said.split("\n").includes(token)),
		Effect.repeat({ schedule: Schedule.spaced(100), until: (each) => each }),
		Effect.timeout("3 seconds"),
		Effect.orElseSucceed(() => false),
	)
	browser.run(ShellCommand.cases.CloseTab.make({ id: leaving }))
	const asked = yield* heard
	// The tab left sight as it closed; a page that asks brings it back for the question, a moment after its
	// handler ran.
	const back =
		asked &&
		(yield* Effect.sync(open).pipe(
			Effect.repeat({ schedule: Schedule.spaced(50), until: (each) => each }),
			Effect.timeout("1 second"),
			Effect.orElseSucceed(() => false),
		))
	// Answered Stay, the tab outlasts the deadline that closes a page that never answers.
	let stayed = false
	if (back) {
		yield* Effect.sleep("3500 millis")
		stayed = open()
		if (!stayed) return yield* Effect.die("A page answered Stay to Leave this site? was closed anyway")
		yield* leaver.run(`(()=>{window.barkMayLeave=true;return true})()`)
		browser.run(ShellCommand.cases.CloseTab.make({ id: leaving }))
		// The sidebar hides the tab immediately. Check the actual close acknowledgement before
		// the three-second hung-page fallback can mask a missing Chromium close event.
		yield* until("Chromium to acknowledge the close", () => leaver.isDestroyed(), 2_000)
	}
	yield* until("the tab that asked to close", () => !open() && browser.state().tabs.length === count)
	if (home !== null) browser.run(ShellCommand.cases.SelectTab.make({ id: home }))
	yield* until("the check site in front", () => browser.activeTabId() === home)
	if (stayed)
		return console.log(
			"A page that asks before it is left ran its handler and was asked about: Stay kept its tab, and it closed once the page let it go",
		)
	const heading = yield* page.run("document.querySelector('h1').textContent")
	// The Mac's Chromium asks (`asksToLeave` in `engine/chromium/engine.ts`): a tab gone without Stay was
	// never asked about.
	if (heading === "Chromium" && process.platform === "darwin")
		return yield* Effect.die(
			"A Chromium page that asks before it is left closed without Leave this site?",
		)
	if (asked) return console.log("A page that asks before it is left ran its handler, and its tab closed")
	// Known gap (`docs/testing.md`): WebKit has no public delegate for beforeunload, and closes the tab.
	if (heading !== "WebKit") return yield* Effect.die("The page was closed without its beforeunload")
	console.log("WebKit closed a tab whose page asks before it is left, without asking: not checked")
})
