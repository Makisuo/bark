/**
 * Where Bark's usage events, spans and logs go on their way to Maple (`apps/shell/src/telemetry.ts`), so no
 * Bark carries the ingest key: it posts here with a placeholder, and this Worker posts the same body on to
 * the same path at Maple with the key it keeps as a secret (`MAPLE_INGEST_KEY`). It takes nothing but
 * those paths, nothing large, only so much from one address in a minute (`LIMITER`, in `wrangler.jsonc`)
 * and only what reads as Bark's (`bark.ts`).
 *
 * It also takes feedback from Bark's feedback sheet, and files it as a GitHub issue (`feedback.ts`).
 */
import { Option } from "effect"
import { barkEvents, isBarkLogs, isBarkTraces } from "./bark.ts"
import {
	FEEDBACK_PATH,
	type FeedbackEnv,
	fileFeedback,
	MAX_FEEDBACK_BYTES,
	SCREENSHOT_PATH,
	serveScreenshot,
	unreachable,
} from "./feedback.ts"

export interface Env extends FeedbackEnv {
	/** Maple's ingest key, set with `wrangler secret put MAPLE_INGEST_KEY`. */
	readonly MAPLE_INGEST_KEY?: string
	/** Maple's ingest, `https://ingest.eu.maple.dev`, where Bark's organization is. */
	readonly MAPLE_ENDPOINT: string
	readonly LIMITER: RateLimit
}

const whole = (isBark: (text: string) => boolean) => (text: string) =>
	isBark(text) ? Option.some(text) : Option.none()

/**
 * The paths Bark posts to, which are Maple's own: events, and OTLP's traces and logs. Each keeps what is
 * Bark's in a batch, or nothing.
 */
const PATHS = new Map([
	["/v1/events", barkEvents],
	["/v1/traces", whole(isBarkTraces)],
	["/v1/logs", whole(isBarkLogs)],
])
/** A batch of events or spans from one Bark is well under this; anything far past it is not Bark's. */
export const MAX_BODY_BYTES = 1024 * 1024

const refuse = (status: number, message: string, headers?: HeadersInit) =>
	new Response(message, { status, headers })

/** The body, read only as far as `max`: `undefined` for one longer, whatever length it claims. */
const readCapped = async (request: Request, max = MAX_BODY_BYTES): Promise<Uint8Array | undefined> => {
	if (request.body === null) return new Uint8Array()
	const chunks: Array<Uint8Array> = []
	let size = 0
	const reader = request.body.getReader()
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		size += value.byteLength
		if (size > max) {
			await reader.cancel()
			return undefined
		}
		chunks.push(value)
	}
	const body = new Uint8Array(size)
	let offset = 0
	for (const chunk of chunks) {
		body.set(chunk, offset)
		offset += chunk.byteLength
	}
	return body
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false })
const decodeText = (body: Uint8Array) => {
	try {
		return utf8.decode(body)
	} catch {
		return undefined
	}
}

/** Takes one report from the feedback sheet and files it, or says why it will not. */
const handleFeedback = async (
	request: Request,
	env: Env,
	forward: (url: string, init: RequestInit) => Promise<Response>,
): Promise<Response> => {
	if (request.method !== "POST") return refuse(405, "Method not allowed", { allow: "POST" })
	if (Number(request.headers.get("content-length") ?? 0) > MAX_FEEDBACK_BYTES)
		return refuse(413, "Too large")
	const { success } = await env.FEEDBACK_LIMITER.limit({
		key: request.headers.get("cf-connecting-ip") ?? "unknown",
	})
	if (!success) return refuse(429, "Too many requests")
	if (request.headers.get("content-encoding") !== null) return refuse(415, "Not Bark's")
	const body = await readCapped(request, MAX_FEEDBACK_BYTES)
	if (body === undefined) return refuse(413, "Too large")
	const text = decodeText(body)
	if (text === undefined) return refuse(400, "Not a report")
	return fileFeedback(text, new URL(request.url).origin, env, forward)
}

/** Forwards one batch to Maple, or files feedback, or says why it will not. */
export const handle = async (
	request: Request,
	env: Env,
	forward: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<Response> => {
	const path = new URL(request.url).pathname
	if (path === FEEDBACK_PATH) return handleFeedback(request, env, forward)
	if (path.startsWith(SCREENSHOT_PATH)) {
		if (request.method !== "GET") return refuse(405, "Method not allowed", { allow: "GET" })
		return serveScreenshot(path.slice(SCREENSHOT_PATH.length), env)
	}
	const keep = PATHS.get(path)
	if (keep === undefined) return refuse(404, "Not found")
	if (request.method !== "POST") return refuse(405, "Method not allowed", { allow: "POST" })
	if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return refuse(413, "Too large")
	const key = env.MAPLE_INGEST_KEY ?? ""
	if (key === "") return refuse(503, "Not configured")
	const { success } = await env.LIMITER.limit({ key: request.headers.get("cf-connecting-ip") ?? "unknown" })
	if (!success) return refuse(429, "Too many requests")
	// Bark sends plain JSON: a compressed body, or one that is not text, is not Bark's.
	if (request.headers.get("content-encoding") !== null) return refuse(415, "Not Bark's")
	// Measured as it is read, as a body may claim any length or none.
	const body = await readCapped(request)
	if (body === undefined) return refuse(413, "Too large")
	const text = decodeText(body)
	if (text === undefined) return refuse(400, "Not Bark's")
	const kept = keep(text)
	if (Option.isNone(kept)) return refuse(400, "Not Bark's")
	const headers = new Headers({
		authorization: `Bearer ${key}`,
		"content-type": request.headers.get("content-type") ?? "application/json",
		"user-agent": "bark-events",
	})
	const upstream = await forward(`${env.MAPLE_ENDPOINT.replace(/\/$/, "")}${path}`, {
		method: "POST",
		body: kept.value,
		headers,
	}).catch(unreachable("Maple"))
	if (upstream === undefined) return refuse(502, "Maple could not be reached")
	// Maple's answer goes back as it is, without what it says about itself.
	return new Response(upstream.body, {
		status: upstream.status,
		headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" },
	})
}
