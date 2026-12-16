import { createContext, runInContext } from "node:vm"
import { describe, expect, it } from "vitest"
import { IN_USE_PROBE, installActivity } from "./activity-page.ts"

/**
 * A page with just enough of the DOM for the script, running the same self-contained source both engines
 * inject, then asked with the probe the shell runs.
 */
const page = (top = true) => {
	const listeners = new Map<string, Array<(event: unknown) => void>>()
	class Element {
		isConnected = true
	}
	class HTMLElement extends Element {
		isContentEditable = false
		textContent: string | null = ""
	}
	class HTMLInputElement extends HTMLElement {
		type = "text"
		value = ""
		checked = false
		defaultChecked = false
	}
	class HTMLTextAreaElement extends HTMLElement {
		value = ""
	}
	class HTMLSelectElement extends HTMLElement {
		options: Array<{ selected: boolean; defaultSelected: boolean }> = []
	}
	class RTCPeerConnection {
		connectionState = "new"
		iceConnectionState = "new"
	}
	class Track {
		readyState = "live"
	}
	class MediaStream {
		readonly tracks = [new Track()]
		getTracks() {
			return this.tracks
		}
	}
	class MediaDevices {
		getUserMedia() {
			return Promise.resolve(new MediaStream())
		}
	}
	class USBDevice {
		opened = false
		open() {
			this.opened = true
			return Promise.resolve()
		}
	}
	const location = { href: "https://mail.example/compose" }
	const document = {
		pictureInPictureElement: null as object | null | undefined,
		addEventListener: (type: string, listener: (event: unknown) => void) =>
			listeners.set(type, [...(listeners.get(type) ?? []), listener]),
	}
	const context = createContext({
		Element,
		HTMLElement,
		HTMLInputElement,
		HTMLTextAreaElement,
		HTMLSelectElement,
		RTCPeerConnection,
		webkitRTCPeerConnection: RTCPeerConnection,
		MediaDevices,
		USBDevice,
		WeakRef,
		Promise,
		Reflect,
		Proxy,
		Object,
		Symbol,
		location,
		document,
		onbeforeunload: null,
	})
	runInContext("window = globalThis", context)
	if (!top) runInContext("top = {}", context)
	else runInContext("top = globalThis", context)
	runInContext(`(${installActivity.toString()})()()`, context)
	const fire = (type: string, target: unknown, isTrusted = true) => {
		for (const listener of listeners.get(type) ?? [])
			listener({ isTrusted, composedPath: () => [target] })
	}
	return {
		context,
		location,
		document,
		fire,
		// BOUNDARY: what the probe gives, as the shell would be given it.
		ask: (): unknown => runInContext(IN_USE_PROBE, context),
		make: <T>(name: string): T => runInContext(`new ${name}()`, context),
	}
}

describe("the page's activity, as the shell asks it before a tab sleeps", () => {
	it("says nothing of a page in the middle of nothing", () => {
		expect(page().ask()).toEqual([])
	})

	it("counts text the person typed and has not sent, and not what a script filled in", () => {
		const tab = page()
		const field = tab.make<{ value: string }>("HTMLInputElement")
		field.value = "Dear team,"
		tab.fire("input", field, false)
		expect(tab.ask()).toEqual([])
		tab.fire("input", field)
		expect(tab.ask()).toEqual(["Typed"])
		// Sent: the field is emptied, or the page went elsewhere.
		field.value = ""
		expect(tab.ask()).toEqual([])
		field.value = "again"
		tab.fire("input", field)
		tab.location.href = "https://mail.example/sent"
		expect(tab.ask()).toEqual([])
	})

	it("counts a ticked box, a changed choice and an edited rich text, and not a removed field", () => {
		const tab = page()
		const box = tab.make<{ checked: boolean }>("HTMLInputElement")
		Object.assign(box, { type: "checkbox", checked: true })
		tab.fire("change", box)
		expect(tab.ask()).toEqual(["Typed"])
		box.checked = false
		const select = tab.make<{ options: Array<{ selected: boolean; defaultSelected: boolean }> }>(
			"HTMLSelectElement",
		)
		select.options = [{ selected: true, defaultSelected: false }]
		tab.fire("change", select)
		expect(tab.ask()).toEqual(["Typed"])
		select.options = [{ selected: true, defaultSelected: true }]
		const editor = tab.make<{ isContentEditable: boolean; textContent: string; isConnected: boolean }>(
			"HTMLElement",
		)
		Object.assign(editor, { isContentEditable: true, textContent: "  a draft " })
		tab.fire("input", editor)
		expect(tab.ask()).toEqual(["Typed"])
		editor.isConnected = false
		expect(tab.ask()).toEqual([])
	})

	it("counts the page's own onbeforeunload, and not a listener a framework added", () => {
		const tab = page()
		runInContext("addEventListener = () => {}; addEventListener('beforeunload', () => {})", tab.context)
		expect(tab.ask()).toEqual([])
		runInContext("onbeforeunload = () => 'Unsaved changes'", tab.context)
		expect(tab.ask()).toEqual(["BeforeUnload"])
	})

	it("counts a call while it is connected, with the camera and microphone off", () => {
		const tab = page()
		const call = tab.make<{ connectionState: string }>("RTCPeerConnection")
		expect(runInContext("new RTCPeerConnection() instanceof RTCPeerConnection", tab.context)).toBe(true)
		expect(tab.ask()).toEqual([])
		call.connectionState = "connected"
		expect(tab.ask()).toEqual(["Call"])
		call.connectionState = "closed"
		expect(tab.ask()).toEqual([])
	})

	it("counts a call made by WebKit's old name, which stays the same class", () => {
		const tab = page()
		expect(runInContext("webkitRTCPeerConnection === RTCPeerConnection", tab.context)).toBe(true)
		const call = tab.make<{ connectionState: string }>("webkitRTCPeerConnection")
		call.connectionState = "connected"
		expect(tab.ask()).toEqual(["Call"])
	})

	it("counts the camera or microphone while a track it gave is live", async () => {
		const tab = page()
		const stream = await runInContext("new MediaDevices().getUserMedia({ audio: true })", tab.context)
		expect(tab.ask()).toEqual(["Capture"])
		stream.getTracks()[0].readyState = "ended"
		expect(tab.ask()).toEqual([])
	})

	it("counts a device the page opened while it is open", async () => {
		const tab = page()
		const device = tab.make<{ open: () => Promise<void>; opened: boolean }>("USBDevice")
		expect(tab.ask()).toEqual([])
		await device.open()
		expect(tab.ask()).toEqual(["Device"])
		device.opened = false
		expect(tab.ask()).toEqual([])
	})

	it("counts a video in Picture in Picture", () => {
		const tab = page()
		tab.document.pictureInPictureElement = {}
		expect(tab.ask()).toEqual(["PictureInPicture"])
	})

	// WebKit's views have neither Picture in Picture API: absent says nothing, or no page would sleep.
	it("takes a browser without Picture in Picture for a page not in it", () => {
		const tab = page()
		tab.document.pictureInPictureElement = undefined
		expect(tab.ask()).toEqual([])
	})

	it("watches nothing in a frame inside the page, which is not asked", () => {
		const frame = page(false)
		expect(runInContext(`Object.hasOwn(window, Symbol.for("bark.inUse"))`, frame.context)).toBe(false)
	})
})
