/**
 * Where Bark's usage events, spans and logs go on their way to Maple (`apps/shell/src/telemetry.ts`), so no
 * Bark carries the ingest key: it posts here with a placeholder, and this Worker posts the same body on to
 * the same path at Maple with the key it keeps as a secret (`MAPLE_INGEST_KEY`). It takes nothing but
 * those paths, nothing large, only so much from one address in a minute (`LIMITER`, in `wrangler.jsonc`)
 * and only what reads as Bark's (`bark.ts`).
 */
import { Option } from "effect"
import { barkEvents, isBarkLogs, isBarkTraces } from "./bark.ts"

export interface Env {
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

/** The body, read only as far as `MAX_BODY_BYTES`: `undefined` for one longer, whatever length it claims. */
const readCapped = async (request: Request): Promise<Uint8Array | undefined> => {
	if (request.body === null) return new Uint8Array()
	const chunks: Array<Uint8Array> = []
	let size = 0
	const reader = request.body.getReader()
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		size += value.byteLength
		if (size > MAX_BODY_BYTES) {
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

/** Forwards one batch to Maple, or says why it will not. */
export const handle = async (
	request: Request,
	env: Env,
	forward: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<Response> => {
	const path = new URL(request.url).pathname
	const keep = PATHS.get(path)
	if (keep === undefined) return refuse(404, "Not found")
	if (request.method !== "POST") return refuse(405, "Method not allowed", { allow: "POST" })
	if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return refuse(413, "Too large")
	const key = env.MAPLE_INGEST_KEY ?? ""
	if (key === "") return refuse(503, "Not configured")
	const { success } = await env.LIMITER.limit({ key: request.headers.get("cf-connecting-ip") ?? "unknown" })
	if (!success) return refuse(429, "Too many requests")
	// Measured as it is read, as a body may claim any length or none.
	const body = await readCapped(request)
	if (body === undefined) return refuse(413, "Too large")
	// Bark sends plain JSON: a compressed body, or one that is not text, is not Bark's.
	if (request.headers.get("content-encoding") !== null) return refuse(415, "Not Bark's")
	const text = decodeText(body)
	if (text === undefined) return refuse(400, "Not Bark's")
	const kept = keep(text)
	if (Option.isNone(kept)) return refuse(400, "Not Bark's")
	const headers = new Headers({
		authorization: `Bearer ${key}`,
		"content-type": request.headers.get("content-type") ?? "application/json",
		"user-agent": request.headers.get("user-agent") ?? "bark-events",
	})
	const upstream = await forward(`${env.MAPLE_ENDPOINT.replace(/\/$/, "")}${path}`, {
		method: "POST",
		body: kept.value,
		headers,
	}).catch(() => undefined)
	if (upstream === undefined) return refuse(502, "Maple could not be reached")
	// Maple's answer goes back as it is, without what it says about itself.
	return new Response(upstream.body, {
		status: upstream.status,
		headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" },
	})
}
