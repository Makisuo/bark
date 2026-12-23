import type { Page } from "@bark/engine"
import { ShellCommand, type TabId } from "@bark/protocol"
import { Effect, Option, Schedule } from "effect"
import { Browser } from "../../browser.ts"
import { CHECK_SLOW } from "./check.ts"

/** Where each page of the check says whether it was frozen, for a page that is not to read. */
const told = (name: string) => `bark-freezing-${name}`

/** The page writes down each freeze and resume as it happens: a frozen page cannot be asked. */
const listen = (name: string) => `(()=>{
	const key=${JSON.stringify(told(name))}
	localStorage.removeItem(key)
	document.addEventListener("freeze",()=>localStorage.setItem(key,"frozen"))
	document.addEventListener("resume",()=>localStorage.setItem(key,"resumed"))
})()`

/** Asks for the late page again and again, so a request of the page is always outstanding, until stopped. */
const REQUESTS = `(()=>{
	const stop=new AbortController()
	window.barkStop=()=>stop.abort()
	const again=()=>fetch(${JSON.stringify(CHECK_SLOW.path)},{cache:"no-store",signal:stop.signal}).then((r)=>r.text()).then(again,()=>{})
	again()
})()`

/**
 * Plays a second of silence over and over until stopped: nothing the browser could hear. It is not muted, as
 * Chromium itself pauses muted audio in a hidden tab (`PauseMutedBackgroundAudio`). It plays in a frame, which
 * tells the shell of no clip this short (`media-page.ts`): the shell takes back a page that says it plays, and
 * this is of what Chromium keeps awake by itself.
 */
const SILENT_MEDIA = `(()=>{
	const rate=8000,bytes=new Uint8Array(44+rate),view=new DataView(bytes.buffer)
	const text=(at,value)=>{for(let i=0;i<value.length;i++)bytes[at+i]=value.charCodeAt(i)}
	text(0,"RIFF");view.setUint32(4,36+rate,true);text(8,"WAVEfmt ");view.setUint32(16,16,true)
	view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,rate,true);view.setUint32(28,rate,true)
	view.setUint16(32,1,true);view.setUint16(34,8,true);text(36,"data");view.setUint32(40,rate,true);bytes.fill(128,44)
	const frame=document.body.appendChild(document.createElement("iframe"))
	const audio=new frame.contentWindow.Audio(URL.createObjectURL(new Blob([bytes],{type:"audio/wav"})))
	audio.loop=true
	window.barkStop=()=>audio.pause()
	return audio.play().then(()=>!audio.paused,()=>false)
})()`

/**
 * Chromium's tab freezing with waits of a second or two (`BARK_TAB_FREEZING=quick`, `app.rs`), in a CEF built
 * with `tab-freezing.patch`: a hidden page the shell lets go freezes, and resumes as the shell takes it back.
 * One the shell never let go does not, nor one with a request on its way, nor one that plays silent media,
 * and both of those freeze once that is over, so nothing else had kept them awake.
 */
export const checkFreezing = Effect.fn("Trial.checkFreezing")(function* (site: string) {
	const browser = yield* Browser
	const opened: Array<TabId> = []
	const open = Effect.fnUntraced(function* (name: string, inFront = false) {
		const id = browser.openTab(new URL("/", site).href, inFront, "Today")
		opened.push(id)
		const loaded = () => {
			const page = browser.contentsOf(id)
			return page !== undefined && page.url() !== "" && !page.isLoading()
		}
		yield* Effect.sync(loaded).pipe(
			Effect.repeat({ schedule: Schedule.spaced(20), until: Boolean }),
			Effect.timeout("10 seconds"),
		)
		const page = browser.contentsOf(id)
		if (page === undefined) return yield* Effect.die(`The ${name} tab has no page`)
		yield* page.run(listen(name))
		return page
	})
	const letGo = (page: Page) => Option.map(page.freezing, (freezing) => freezing.freeze())

	const held = yield* open("held")
	const said = (name: string) => held.run(`localStorage.getItem(${JSON.stringify(told(name))})`)
	const become = (name: string, state: "frozen" | "resumed") =>
		said(name).pipe(
			Effect.repeat({ schedule: Schedule.spaced(100), until: (each) => each === state }),
			Effect.timeout("20 seconds"),
			Effect.tapError(() => Effect.sync(() => console.error(`The ${name} page was never ${state}`))),
		)
	const before = browser.activeTabId()
	const busy = {
		requesting: yield* open("requesting"),
		silent: yield* open("silent", true),
	}
	yield* busy.requesting.run(REQUESTS)
	// Pressed in a tab in front, as a person presses it, and then left: Chromium lets no sound start by itself,
	// and loads no media in a tab nobody has looked at.
	if ((yield* busy.silent.run(SILENT_MEDIA, true)) !== true)
		return yield* Effect.die("The silent page's media did not start")
	if (before !== null) browser.run(ShellCommand.cases.SelectTab.make({ id: before }))
	const idle = yield* open("idle")
	if (Option.isNone(idle.freezing)) return yield* Effect.die("The engine says it freezes no page")

	letGo(busy.requesting)
	letGo(busy.silent)
	letGo(idle)
	yield* become("idle", "frozen")
	// Longer than the idle page's own wait: what is awake after it is awake for a reason.
	yield* Effect.sleep("4 seconds")
	if (Option.exists(busy.silent.freezing, (freezing) => !freezing.isFrozen()))
		return yield* Effect.die("The shell took the silent page back, so Chromium was not asked to spare it")
	for (const name of ["held", "requesting", "silent"])
		if ((yield* said(name)) !== null) return yield* Effect.die(`The ${name} page was frozen`)

	yield* Effect.sync(() => Option.map(idle.freezing, (freezing) => freezing.resume()))
	yield* become("idle", "resumed")

	for (const [name, page] of Object.entries(busy)) {
		yield* page.run("window.barkStop()")
		yield* become(name, "frozen")
	}
	for (const id of opened) browser.run(ShellCommand.cases.CloseTab.make({ id }))
	console.log(
		"Chromium froze a page the shell let go and resumed it when asked, and none that was held, had a request on its way or played silent media",
	)
})
