import { describe, expect, it } from "vitest"
import { type Env, handle, MAX_BODY_BYTES } from "./proxy.ts"

const env = (overrides: Partial<Env> = {}): Env => ({
	MAPLE_INGEST_KEY: "maple_sk_secret",
	MAPLE_ENDPOINT: "https://ingest.maple.dev/",
	LIMITER: { limit: async () => ({ success: true }) },
	...overrides,
})

const post = (body: string, path = "/v1/events") =>
	new Request(`https://events.barkbrowser.com${path}`, {
		method: "POST",
		body,
		headers: { "content-type": "application/x-ndjson", "cf-connecting-ip": "203.0.113.7" },
	})

/** Records what was forwarded, and answers as Maple does. */
const recorder = () => {
	const sent: Array<{ url: string; init: RequestInit }> = []
	const forward = async (url: string, init: RequestInit) => {
		sent.push({ url, init })
		return new Response("{}", { status: 202, headers: { "content-type": "application/json" } })
	}
	return { sent, forward }
}

describe("handle", () => {
	it("answers 502 when Maple cannot be reached", async () => {
		const unreachable = async () => {
			throw new TypeError("network down")
		}
		expect((await handle(post("{}"), env(), unreachable)).status).toBe(502)
	})

	it("forwards a batch to Maple's events with the key it keeps", async () => {
		const { sent, forward } = recorder()
		const response = await handle(post('{"name":"app_launched"}\n'), env(), forward)
		expect(response.status).toBe(202)
		expect(sent).toHaveLength(1)
		expect(sent[0]?.url).toBe("https://ingest.maple.dev/v1/events")
		const headers = new Headers(sent[0]?.init.headers)
		expect(headers.get("authorization")).toBe("Bearer maple_sk_secret")
		expect(headers.get("content-type")).toBe("application/x-ndjson")
		expect(new TextDecoder().decode(sent[0]?.init.body as Uint8Array)).toBe('{"name":"app_launched"}\n')
	})

	it("forwards spans and logs to the same path at Maple", async () => {
		const { sent, forward } = recorder()
		expect((await handle(post("{}", "/v1/traces"), env(), forward)).status).toBe(202)
		expect((await handle(post("{}", "/v1/logs"), env(), forward)).status).toBe(202)
		expect(sent.map(({ url }) => url)).toEqual([
			"https://ingest.maple.dev/v1/traces",
			"https://ingest.maple.dev/v1/logs",
		])
	})

	it("takes nothing but a POST to Maple's paths", async () => {
		const { sent, forward } = recorder()
		expect((await handle(post("{}", "/v1/other"), env(), forward)).status).toBe(404)
		expect((await handle(post("{}", "/v1/metrics"), env(), forward)).status).toBe(404)
		const get = new Request("https://events.barkbrowser.com/v1/events")
		expect((await handle(get, env(), forward)).status).toBe(405)
		expect(sent).toHaveLength(0)
	})

	it("turns away a body too large to be Bark's", async () => {
		const { sent, forward } = recorder()
		const response = await handle(post("x".repeat(MAX_BODY_BYTES + 1)), env(), forward)
		expect(response.status).toBe(413)
		expect(sent).toHaveLength(0)
	})

	it("turns away an address past its limit, and everything while it has no key", async () => {
		const { sent, forward } = recorder()
		const limited = env({ LIMITER: { limit: async () => ({ success: false }) } })
		expect((await handle(post("{}"), limited, forward)).status).toBe(429)
		expect((await handle(post("{}"), env({ MAPLE_INGEST_KEY: undefined }), forward)).status).toBe(503)
		expect(sent).toHaveLength(0)
	})
})
