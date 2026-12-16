/**
 * Whether Widevine fails in a Chromium page, from inside it, for the shell to offer the page in WebKit,
 * whose FairPlay the services that refuse Bark's Chromium all serve (`docs/media.md`). Chromium's media
 * script runs it in every frame of the page's process before the page's own scripts (`engine.ts`), and
 * it tells the shell through the media player's binding. A player frame of another site runs in another
 * process, which the script does not reach, so its failure is not seen.
 *
 * It wraps the Encrypted Media Extensions a player goes through, and tells only of the content decryption
 * module itself failing a playback: keys of a watched key system that a `<video>` or `<audio>` element was
 * given (`setMediaKeys`), and then
 * - a licence the module refused (`MediaKeySession.update` rejected), before any licence worked in the
 *   frame; or
 * - every key of every open session of those keys `internal-error`.
 *
 * Nothing else counts, so that a site is not offered WebKit for what WebKit would not fix:
 * - a licence server that never answers, answers late or refuses with a 403 or for the viewer's country:
 *   the page hands the module no licence, and the session is left or closed unanswered;
 * - a session the page closes itself (another title, a preview cut short, a player reloading);
 * - an `update` refused other than as a `TypeError`, which is how Chromium tells of a response its module
 *   cannot read: `InvalidStateError` (the session was closed already), `NotSupportedError` and
 *   `QuotaExceededError` are no refused licence; nor is an `update` given no response, or an empty one (a
 *   player that passes on a failed request's empty body), or refused after a licence worked in the frame;
 * - `output-restricted` keys (HDCP), which WebKit cannot play either, and an HD session restricted beside a
 *   usable SD one;
 * - keys only asked for (fingerprinting scripts) or that no element plays.
 *
 * The wrappers are Proxies of the native functions, with their names, lengths and source text, and the
 * page's own promise from `update` is left unhandled for the page: the script watches a promise of its own.
 * A playback tells once. After Cra's `WidevineSignal`.
 *
 * BOUNDARY: a page can call the binding itself, so the shell decodes what it says with `WidevineFailure`,
 * and only ever asks the person (`browser.ts`).
 */
import type { WidevineFailureReason } from "@bark/protocol"

/** What the frame tells the shell: how a playback's Widevine failed, and the frame's origin. */
type Post = (
	channel: "widevine",
	payload: { readonly reason: WidevineFailureReason; readonly origin: string },
) => void

/** The key systems whose failures are offered WebKit: Widevine's, by prefix. */
export const WIDEVINE_KEY_SYSTEMS: ReadonlyArray<string> = ["com.widevine"]

/**
 * Chromium's media script runs this function by source at document start, with the key systems to watch.
 * Keep it self-contained.
 */
export const installWidevine = (keySystems: ReadonlyArray<string>) => (post: Post) => {
	// Encrypted Media Extensions are only in a secure context's frames.
	if (!("MediaKeys" in globalThis) || !("MediaKeySystemAccess" in globalThis)) return
	const watches = (keySystem: string) => keySystems.some((prefix) => keySystem.startsWith(prefix))
	/** MediaKeys of a watched key system. */
	const watched = new WeakSet<MediaKeys>()
	/** Of those, the ones a media element was given: keys no element plays tell nothing. */
	const attached = new WeakSet<MediaKeys>()
	/** Each watched MediaKeys' open sessions: one playback. */
	const playbacks = new WeakMap<MediaKeys, Set<MediaKeySession>>()
	/** Each watched session's keys, whether it asked for a licence, and whether the page closed it. */
	const sessions = new WeakMap<
		MediaKeySession,
		{ readonly keys: MediaKeys; asked: boolean; closing: boolean }
	>()
	/** The playbacks that told. */
	const told = new WeakSet<MediaKeys>()
	/** A licence worked in this frame: a refusal after that is of a session, not of the module. */
	let licensed = false

	const fail = (keys: MediaKeys, reason: WidevineFailureReason) => {
		if (!attached.has(keys) || told.has(keys)) return
		told.add(keys)
		post("widevine", { reason, origin: location.origin })
	}
	const ignore = () => {}
	/** Every key of every open session of the playback `internal-error`, and none still waiting for keys. */
	const keysFailed = (keys: MediaKeys) => {
		const open = [...(playbacks.get(keys) ?? [])]
		return (
			open.length > 0 &&
			open.every((session) => {
				const statuses: Array<MediaKeyStatus> = []
				session.keyStatuses.forEach((status) => statuses.push(status))
				return statuses.length > 0 && statuses.every((status) => status === "internal-error")
			})
		)
	}
	/** A licence the module could not take: Chromium rejects `update` with a `TypeError` for it. */
	const refusedByModule = (reason: Error) => reason instanceof TypeError

	// Known by its own key system: Shaka Player gets its access from `navigator.mediaCapabilities`, never
	// from `requestMediaKeySystemAccess`.
	MediaKeySystemAccess.prototype.createMediaKeys = new Proxy(
		MediaKeySystemAccess.prototype.createMediaKeys,
		{
			apply: (target, self: MediaKeySystemAccess, args: []) => {
				const made = target.apply(self, args)
				try {
					if (watches(self.keySystem)) made.then((keys) => watched.add(keys), ignore)
				} catch {
					// Not an access: `createMediaKeys` has refused it already.
				}
				return made
			},
		},
	)
	HTMLMediaElement.prototype.setMediaKeys = new Proxy(HTMLMediaElement.prototype.setMediaKeys, {
		apply: (target, self: HTMLMediaElement, args: [MediaKeys | null]) => {
			const [keys] = args
			if (keys !== null && keys !== undefined && watched.has(keys)) attached.add(keys)
			return target.apply(self, args)
		},
	})
	MediaKeys.prototype.createSession = new Proxy(MediaKeys.prototype.createSession, {
		apply: (target, self: MediaKeys, args: [MediaKeySessionType?]) => {
			const session = target.apply(self, args)
			if (!watched.has(self)) return session
			const known = { keys: self, asked: false, closing: false }
			sessions.set(session, known)
			const open = playbacks.get(self) ?? new Set<MediaKeySession>()
			playbacks.set(self, open.add(session))
			session.closed.then(() => open.delete(session), ignore)
			session.addEventListener("message", (event) => {
				if (event.messageType === "license-request") known.asked = true
			})
			session.addEventListener("keystatuseschange", () => {
				if (!known.closing && keysFailed(self)) fail(self, "KeysFailed")
			})
			return session
		},
	})
	MediaKeySession.prototype.close = new Proxy(MediaKeySession.prototype.close, {
		apply: (target, self: MediaKeySession, args: []) => {
			const known = sessions.get(self)
			if (known !== undefined) {
				known.closing = true
				playbacks.get(known.keys)?.delete(self)
			}
			return target.apply(self, args)
		},
	})
	MediaKeySession.prototype.update = new Proxy(MediaKeySession.prototype.update, {
		apply: (target, self: MediaKeySession, args: [BufferSource]) => {
			const updated = target.apply(self, args)
			const known = sessions.get(self)
			// A page's script can call it with nothing, or with null: the native call rejects that itself.
			const response: BufferSource | null | undefined = args[0]
			// No response, or an empty one, was no licence: the page had none to give.
			if (
				known === undefined ||
				response === undefined ||
				response === null ||
				response.byteLength === 0
			)
				return updated
			// The page gets a promise of its own, so a refusal it does not handle is still unhandled for it.
			return new Promise<void>((resolve, reject) =>
				updated.then(
					() => {
						// A server certificate or an individualization answered is no licence.
						if (known.asked) licensed = true
						resolve()
					},
					(reason) => {
						if (known.asked && !known.closing && !licensed && refusedByModule(reason))
							fail(known.keys, "Refused")
						reject(reason)
					},
				),
			)
		},
	})
}
