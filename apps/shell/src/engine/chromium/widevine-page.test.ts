import { runInNewContext } from "node:vm"
import { describe, expect, it } from "vitest"
import { installWidevine, WIDEVINE_KEY_SYSTEMS } from "./widevine-page.ts"

type Listener = (event: { readonly messageType?: string }) => void

/** The errors a content decryption module's `update` rejects with, by name. */
class DOMException extends Error {
	constructor(
		message: string,
		override readonly name: string,
	) {
		super(message)
	}
}

/**
 * A frame with just enough Encrypted Media Extensions for the script, running the same self-contained
 * source Chromium's pages get. A licence of "good" makes a usable key, "unsupported" and "quota" are
 * refused as `NotSupportedError` and `QuotaExceededError`, and any other the module refuses as Chromium
 * does one it cannot read, with a `TypeError`; no response, or an empty one, is a `TypeError` before the
 * module, and a closed session refuses everything as `InvalidStateError`.
 */
const frame = (keySystems: ReadonlyArray<string> = WIDEVINE_KEY_SYSTEMS) => {
	const posts: Array<readonly [string, { readonly reason: string; readonly origin: string }]> = []

	class MediaKeySession {
		readonly listeners = new Map<string, Array<Listener>>()
		keyStatuses = new Map<string, string>()
		/** The module's own promise from the last `update`, before the script's wrapper. */
		native: Promise<void> | undefined
		isClosed = false
		#close: () => void = () => {}
		readonly closed = new Promise<void>((resolve) => {
			this.#close = resolve
		})
		addEventListener(type: string, listener: Listener) {
			this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
		}
		emit(type: string, event: { readonly messageType?: string } = {}) {
			for (const listener of this.listeners.get(type) ?? []) listener(event)
		}
		/** The module asks for a licence, or for something else first (`individualization-request`). */
		request(messageType = "license-request") {
			this.emit("message", { messageType })
		}
		update(licence?: string | Uint8Array | null) {
			this.native = this.isClosed
				? Promise.reject(new DOMException("closed", "InvalidStateError"))
				: licence === undefined || licence === null || licence instanceof Uint8Array
					? Promise.reject(new TypeError("The response parameter is empty."))
					: licence === "good"
						? Promise.resolve().then(() => this.statuses("usable"))
						: licence === "unsupported"
							? Promise.reject(new DOMException("unsupported", "NotSupportedError"))
							: licence === "quota"
								? Promise.reject(new DOMException("quota", "QuotaExceededError"))
								: Promise.reject(new TypeError("not a licence"))
			return this.native
		}
		statuses(...statuses: Array<string>) {
			this.keyStatuses = new Map(statuses.map((status, index) => [String(index), status]))
			this.emit("keystatuseschange")
		}
		close() {
			this.isClosed = true
			this.#close()
			return this.closed
		}
	}
	class MediaKeys {
		createSession(_sessionType?: string) {
			return new MediaKeySession()
		}
	}
	class MediaKeySystemAccess {
		constructor(readonly keySystem: string) {}
		createMediaKeys() {
			return Promise.resolve(new MediaKeys())
		}
	}
	class HTMLMediaElement {
		setMediaKeys(_keys: MediaKeys | null) {
			return Promise.resolve()
		}
	}
	const natives = {
		createSession: MediaKeys.prototype.createSession,
		update: MediaKeySession.prototype.update,
		close: MediaKeySession.prototype.close,
	}
	const context = {
		MediaKeySystemAccess,
		MediaKeys,
		MediaKeySession,
		HTMLMediaElement,
		DOMException,
		TypeError,
		location: { origin: "https://films.example" },
		post: (channel: string, payload: { readonly reason: string; readonly origin: string }) =>
			posts.push([channel, payload]),
	}
	runInNewContext(`(${installWidevine.toString()})(${JSON.stringify(keySystems)})(post)`, context)
	const settle = () => new Promise((resolve) => setImmediate(resolve))
	return {
		/** What the frame told the shell. */
		posts,
		reasons: () => posts.map(([, payload]) => payload.reason),
		natives,
		MediaKeys,
		MediaKeySession,
		/** A player's keys of `keySystem`, given to an element unless `attached` is false. */
		keys: async (keySystem = "com.widevine.alpha", attached = true) => {
			const element = new HTMLMediaElement()
			const keys = await new MediaKeySystemAccess(keySystem).createMediaKeys()
			if (attached) await element.setMediaKeys(keys)
			return { element, keys }
		},
		/** A player's keys and one session of them. */
		play: async (keySystem = "com.widevine.alpha", attached = true) => {
			const element = new HTMLMediaElement()
			const keys = await new MediaKeySystemAccess(keySystem).createMediaKeys()
			if (attached) await element.setMediaKeys(keys)
			const session = keys.createSession()
			await settle()
			return Object.assign(session, { element, keys })
		},
		settle,
	}
}

/** Waits for a promise the page would have handled, its rejection kept from failing the test. */
const handled = (promise: Promise<void>) => promise.catch(() => {})

describe("Widevine that fails, in a Chromium frame", () => {
	it("tells of a licence the module refused, with the frame's origin", async () => {
		const page = frame()
		const session = await page.play()
		session.request()
		await handled(session.update("not a licence"))
		await page.settle()
		expect(page.posts).toEqual([["widevine", { reason: "Refused", origin: "https://films.example" }]])
	})

	it("says nothing of a licence that works, or of keys only asked for", async () => {
		const page = frame()
		const session = await page.play()
		session.request()
		await session.update("good")
		await page.play("com.widevine.alpha", false)
		expect(page.posts).toEqual([])
	})

	// Finding 3: a licence server's 403, a block for the viewer's country or a dropped connection hands the
	// module no licence at all.
	it("says nothing of a licence request never answered, answered late, or closed unanswered", async () => {
		const page = frame()
		const forbidden = await page.play()
		forbidden.request()
		const late = await page.play()
		late.request()
		await page.settle()
		await late.update("good")
		const dropped = await page.play()
		dropped.request()
		await dropped.close()
		await page.settle()
		expect(page.posts).toEqual([])
	})

	// Finding 4: another title, a preview cut short or a player reloading closes the session itself.
	it("says nothing of a session the page closed, even when its last licence is refused after", async () => {
		const page = frame()
		const session = await page.play()
		session.request()
		const answer = session.update("bad")
		await session.close()
		await handled(answer)
		session.statuses("internal-error")
		await page.settle()
		expect(page.posts).toEqual([])
	})

	// Finding 5: HDCP and one restricted session beside a usable one are not the module failing.
	it("tells of every key of every session internal-error, and not of output-restricted or one usable", async () => {
		const page = frame()
		const hdcp = await page.play()
		hdcp.statuses("output-restricted")
		const { keys } = await page.keys()
		const hd = keys.createSession()
		const sd = keys.createSession()
		sd.statuses("usable")
		hd.statuses("internal-error")
		await page.settle()
		expect(page.posts).toEqual([])
		const broken = await page.play()
		broken.statuses("internal-error", "internal-error")
		expect(page.reasons()).toEqual(["KeysFailed"])
	})

	it("waits for every open session of a playback before its keys count as failed", async () => {
		const page = frame()
		const { keys } = await page.keys()
		const audio = keys.createSession()
		const video = keys.createSession()
		audio.statuses("internal-error")
		expect(page.posts).toEqual([])
		video.statuses("internal-error")
		expect(page.reasons()).toEqual(["KeysFailed"])
	})

	// Finding 6: a session closed already, other refusals than a licence's, no response or an empty one, and
	// a refusal once a licence worked.
	it("says nothing of a refusal other than a TypeError, no or an empty response, or one after a licence worked", async () => {
		const page = frame()
		const closed = await page.play()
		closed.request()
		closed.isClosed = true
		await handled(closed.update("good"))
		const empty = await page.play()
		empty.request()
		await handled(empty.update(new Uint8Array(0)))
		// Called with nothing, the wrapper hands the native call its rejection, and throws nothing itself.
		await handled(empty.update())
		await handled(empty.update(null))
		for (const licence of ["unsupported", "quota"]) {
			const other = await page.play()
			other.request()
			await handled(other.update(licence))
		}
		await page.settle()
		expect(page.posts).toEqual([])
		// A response the module cannot read is its refusal: Chromium tells of it as a TypeError.
		const malformed = await page.play()
		malformed.request()
		await handled(malformed.update("bad"))
		await page.settle()
		expect(page.reasons()).toEqual(["Refused"])
		page.posts.length = 0
		const working = await page.play()
		working.request()
		await working.update("good")
		const next = await page.play()
		next.request()
		await handled(next.update("bad"))
		await page.settle()
		expect(page.posts).toEqual([])
	})

	it("takes no answered certificate for a licence, nor a refused one for a failed licence", async () => {
		const page = frame()
		const session = await page.play()
		session.request("individualization-request")
		await handled(session.update("bad"))
		await session.update("good")
		session.request()
		await handled(session.update("bad"))
		await page.settle()
		expect(page.reasons()).toEqual(["Refused"])
	})

	it("says nothing of keys no element plays, and counts keys given to one after the session was made", async () => {
		const page = frame()
		const session = await page.play("com.widevine.alpha", false)
		session.request()
		await handled(session.update("bad"))
		session.statuses("internal-error")
		await page.settle()
		expect(page.posts).toEqual([])
		const later = await page.play("com.widevine.alpha", false)
		await later.element.setMediaKeys(later.keys)
		later.request()
		await handled(later.update("bad"))
		await page.settle()
		expect(page.reasons()).toEqual(["Refused"])
	})

	it("tells once a playback", async () => {
		const page = frame()
		const session = await page.play()
		session.request()
		await handled(session.update("bad"))
		await page.settle()
		session.statuses("internal-error")
		expect(page.reasons()).toEqual(["Refused"])
	})

	it("watches only Widevine, or the key systems it is given: Clear Key, for the smoke run", async () => {
		const widevine = frame()
		const clearKey = await widevine.play("org.w3.clearkey")
		clearKey.request()
		await handled(clearKey.update("bad"))
		await widevine.settle()
		expect(widevine.posts).toEqual([])
		const smoke = frame(["com.widevine", "org.w3.clearkey"])
		const session = await smoke.play("org.w3.clearkey")
		session.request()
		await handled(session.update("bad"))
		await smoke.settle()
		expect(smoke.reasons()).toEqual(["Refused"])
	})

	it("wraps the native functions as Proxies with their names, lengths and source text", () => {
		const page = frame()
		const wrapped = page.MediaKeys.prototype.createSession
		expect(wrapped).not.toBe(page.natives.createSession)
		expect(wrapped.name).toBe("createSession")
		expect(wrapped.length).toBe(page.natives.createSession.length)
		expect(Function.prototype.toString.call(wrapped)).toContain("[native code]")
		expect(page.MediaKeySession.prototype.update.name).toBe("update")
		expect(page.MediaKeySession.prototype.close.name).toBe("close")
	})

	it("gives the page a promise of its own from update, which rejects as the module's does", async () => {
		const page = frame()
		const session = await page.play()
		session.request()
		const answer = session.update("bad")
		expect(answer).not.toBe(session.native)
		await expect(answer).rejects.toBeInstanceOf(TypeError)
	})
})
