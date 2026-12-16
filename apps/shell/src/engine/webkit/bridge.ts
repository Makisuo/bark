import { WEBKIT_FEATURES, webKitEngine } from "./engine.ts"
import { Option, Schema } from "effect"
import { securityKeyDevice, securityKeys, securityKeysAvailable } from "../webauthn/host.ts"
import { installSecurityKeys } from "../webauthn/page.ts"
import { isolatedScript as isolated } from "../isolated-page.ts"
import { installMedia } from "../media-page.ts"
import { installActivity } from "../activity-page.ts"
import type { NativeEngine } from "../portable/native.ts"
import { webKitDevTools } from "./devtools.ts"
import { extensionBadge, webKitExtensions } from "./extensions.ts"
import { certificateError, netError } from "./errors.ts"

const keyRequest = Schema.TaggedStruct("SecurityKey", {
	id: Schema.Int,
	serial: Schema.Int,
	origin: Schema.String,
	request: Schema.String,
})
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(keyRequest))
const keyScript = `(${installSecurityKeys.toString()})()(request => window.webkit.messageHandlers.securityKey.postMessage(request))`
/**
 * The page's own handle on its handler, taken before the page's scripts can replace `window.webkit`; and
 * what the page is in the middle of, which the shell asks before it sleeps (`activity-page.ts`).
 */
const mediaScript = `(() => { const handler = window.webkit.messageHandlers.barkMedia; (${installMedia.toString()})()((channel, payload) => handler.postMessage({ channel, payload })); (${installActivity.toString()})()() })()`
/**
 * Bark's isolated world's scripts (`isolated-page.ts`), told through the handler WebKit gives that content
 * world alone, which the page's own scripts cannot reach.
 */
const isolatedScript = isolated(
	`((handler) => handler === undefined ? undefined : (channel, payload) => handler.postMessage({ channel, payload }))(window.webkit?.messageHandlers?.barkIsolated)`,
)

/** Only this adapter knows what WebKit implements and how it reports native failures. */
export const webKit: NativeEngine<"WebKit"> = {
	name: "WebKit",
	isolatedWorlds: true,
	keepsPages: true,
	hooks: { ...webKitEngine, extensionRuntime: webKitExtensions },
	features: WEBKIT_FEATURES,
	drive: webKitDevTools,
	automates: true,
	connect(send) {
		const device = securityKeyDevice()
		const readers = new Map<number, ReturnType<typeof securityKeys>>()
		return {
			create(id): Readonly<Record<string, string>> {
				if (!securityKeysAvailable) return { mediaScript, isolatedScript }
				readers.set(id, securityKeys(device))
				return { keyScript, mediaScript, isolatedScript }
			},
			dispose(id) {
				readers.get(id)?.cancel()
				readers.delete(id)
			},
			close() {
				for (const reader of readers.values()) reader.cancel()
				readers.clear()
			},
			extra(line) {
				const event = decode(line)
				if (Option.isNone(event)) return extensionBadge(line)
				const { id, serial, origin, request } = event.value
				const reader = readers.get(id)
				if (reader)
					void reader.request(origin, request).then((value) => {
						if (readers.get(id) === reader) send({ op: "securityKey", id, serial, value })
					})
				return true
			},
			translate(event) {
				if (event._tag === "Start" || event._tag === "Commit" || event._tag === "Crash")
					readers.get(event.id)?.cancel()
				if (event._tag === "Failed") {
					const { code, message } = netError(event.message, event.domain, event.code)
					return { _tag: "Failed", id: event.id, message, code }
				}
				if (event._tag === "Certificate") {
					const { code, ...asked } = event
					return { ...asked, error: certificateError(code) }
				}
				return event
			},
		}
	},
}
