/**
 * What a tab's page is in the middle of, from inside it, for the shell to leave it awake (`Page.inUse`,
 * `tab-lifecycle.ts`): text typed into it and not sent, a call, the camera, microphone or screen, a device
 * it opened, or a video in Picture in Picture. Each engine runs `installActivity` in the main frame's own
 * world before the page's scripts (with the media player's, `media-page.ts`), and asks with `IN_USE_PROBE`
 * just before the tab would sleep or go to the Archive, as Cra asks its pages.
 *
 * Nothing the page holds crosses to the shell: the answer is a few names (`PageUse`), which the shell
 * decodes. A page can answer what it likes, which only keeps itself awake, or lets itself sleep.
 */

/** What Bark reads of a device the page opened: USB and HID say `opened`, Bluetooth `connected`. */
interface Openable {
	readonly opened?: boolean
	readonly connected?: boolean
	readonly readable?: unknown
}

/** A device class whose opening method Bark wraps. */
interface DeviceClass {
	readonly prototype: Record<
		string,
		((this: Openable, ...args: Array<unknown>) => Promise<Openable | void>) | undefined
	>
}

declare global {
	/** Page APIs TypeScript's DOM library lacks, each absent where the browser lacks it. */
	interface Window {
		readonly USBDevice?: DeviceClass
		readonly HIDDevice?: DeviceClass
		readonly SerialPort?: DeviceClass
		readonly BluetoothRemoteGATTServer?: DeviceClass
		/** WebKit's and Chromium's old name for `RTCPeerConnection`. */
		webkitRTCPeerConnection?: typeof RTCPeerConnection
	}
}

/** Each engine installs this function by source at document start. Keep it self-contained. */
export const installActivity = () => () => {
	// A frame inside the page is not asked: the probe runs in the main frame.
	if (window !== window.top) return
	const key = Symbol.for("bark.inUse")
	if (Object.hasOwn(window, key)) return

	/**
	 * What the person typed into, with the address it was typed at. Only a trusted edit counts, as in Cra:
	 * what a script fills in is the page's own, and text sent by a navigation (the address changed) is gone.
	 */
	const typed = new Map<Element, string>()
	const edited = (event: Event) => {
		if (!event.isTrusted) return
		const target = event.composedPath()[0]
		if (target instanceof Element) typed.set(target, location.href)
	}
	document.addEventListener("input", edited, true)
	document.addEventListener("change", edited, true)
	/** Whether what was typed into `element` is still there to lose. */
	const holdsText = (element: Element) => {
		if (element instanceof HTMLInputElement) {
			if (element.type === "checkbox" || element.type === "radio")
				return element.checked !== element.defaultChecked
			return element.value !== ""
		}
		if (element instanceof HTMLTextAreaElement) return element.value !== ""
		if (element instanceof HTMLSelectElement)
			return [...element.options].some((option) => option.selected !== option.defaultSelected)
		if (element instanceof HTMLElement && element.isContentEditable)
			return (element.textContent ?? "").trim() !== ""
		return false
	}
	const typing = () => {
		for (const [element, at] of typed) {
			if (!element.isConnected || at !== location.href) typed.delete(element)
			else if (holdsText(element)) return true
		}
		return false
	}

	/** What the page made, held weakly so that watching it never keeps it alive. */
	const watched = <T extends object>() => {
		const refs = new Set<WeakRef<T>>()
		return {
			add: (value: T) => void refs.add(new WeakRef(value)),
			some: (live: (value: T) => boolean) => {
				for (const ref of refs) {
					const value = ref.deref()
					if (value === undefined) refs.delete(ref)
					else if (live(value)) return true
				}
				return false
			},
		}
	}

	/**
	 * A call: a peer connection that is connected or connecting. Turning the camera and microphone off
	 * leaves it so, as a muted call is still a call.
	 */
	const calls = watched<RTCPeerConnection>()
	// Older call code makes its connection by WebKit's old name, which is the same class: both are watched,
	// and stay the same class.
	const watching = new Map<typeof RTCPeerConnection, typeof RTCPeerConnection>()
	for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"] as const) {
		const Connection = window[name]
		if (typeof Connection !== "function") continue
		const watcher =
			watching.get(Connection) ??
			new Proxy(Connection, {
				construct: (target, args: ConstructorParameters<typeof RTCPeerConnection>, newTarget) => {
					const connection: RTCPeerConnection = Reflect.construct(target, args, newTarget)
					calls.add(connection)
					return connection
				},
			})
		watching.set(Connection, watcher)
		window[name] = watcher
	}
	const calling = () =>
		calls.some(
			(connection) =>
				connection.connectionState === "connected" ||
				connection.connectionState === "connecting" ||
				connection.iceConnectionState === "checking" ||
				connection.iceConnectionState === "connected" ||
				connection.iceConnectionState === "completed",
		)

	/** The camera, the microphone or the screen: a stream the page asked for with a track still live. */
	const streams = watched<MediaStream>()
	if (typeof MediaDevices === "function")
		for (const name of ["getUserMedia", "getDisplayMedia"] as const) {
			const request = MediaDevices.prototype[name]
			if (typeof request !== "function") continue
			MediaDevices.prototype[name] = function (this: MediaDevices, options?: MediaStreamConstraints) {
				const result = request.call(this, options)
				void result.then(streams.add, () => undefined)
				return result
			}
		}
	const capturing = () =>
		streams.some((stream) => stream.getTracks().some((track) => track.readyState === "live"))

	/** A device the page opened (USB, HID, serial) or connected to (Bluetooth), while it is open. */
	const devices = watched<Openable>()
	/** Watches what `method` of a device class opens, by the device it is called on. */
	const watchOpen = (owner: DeviceClass | undefined, method: string) => {
		const open = owner?.prototype[method]
		if (!owner || !open) return
		owner.prototype[method] = function (this: Openable, ...args: Array<unknown>) {
			devices.add(this)
			return open.apply(this, args)
		}
	}
	watchOpen(window.USBDevice, "open")
	watchOpen(window.HIDDevice, "open")
	watchOpen(window.SerialPort, "open")
	watchOpen(window.BluetoothRemoteGATTServer, "connect")
	const isOpen = (device: Openable) =>
		device.opened === true ||
		device.connected === true ||
		// A serial port has a stream to read while it is open.
		(device.readable !== undefined && device.readable !== null)

	/** A video of the page's in Picture in Picture, or a document of its in a floating window. */
	const picturing = () =>
		// Either is absent where the browser lacks it (WebKit's views lack both): absent is not in use.
		document.pictureInPictureElement != null ||
		("documentPictureInPicture" in window && window.documentPictureInPicture?.window != null)

	Object.defineProperty(window, key, {
		value: () => {
			const uses: Array<string> = []
			if (typing()) uses.push("Typed")
			if (calling()) uses.push("Call")
			if (capturing()) uses.push("Capture")
			if (devices.some(isOpen)) uses.push("Device")
			if (picturing()) uses.push("PictureInPicture")
			return uses
		},
	})
}

/**
 * What the shell runs in a page's main frame to ask what it is in the middle of: what `installActivity`
 * says, and whether the page set its own `onbeforeunload`, as Cra asks. A listener added for
 * `beforeunload` does not count: nearly every framework adds one.
 */
export const IN_USE_PROBE = `(() => {
	const ask = window[Symbol.for("bark.inUse")]
	const uses = typeof ask === "function" ? ask() : []
	if (typeof window.onbeforeunload === "function") uses.push("BeforeUnload")
	return uses
})()`
