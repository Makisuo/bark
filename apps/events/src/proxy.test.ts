import { describe, expect, it } from "vitest"
import { type Env, handle, MAX_BODY_BYTES } from "./proxy.ts"

const env = (overrides: Partial<Env> = {}): Env => ({
	MAPLE_INGEST_KEY: "maple_sk_secret",
	MAPLE_ENDPOINT: "https://ingest.maple.dev/",
	LIMITER: { limit: async () => ({ success: true }) },
	FEEDBACK_REPO: "bark/bark",
	FEEDBACK_SCREENSHOTS: { put: async () => null, get: async () => null },
	FEEDBACK_LIMITER: { limit: async () => ({ success: true }) },
	...overrides,
})

const INSTALL = "0b6f1c3e-4a5d-4e2f-9a8b-7c6d5e4f3a2b"

const event = (name: string, attributes: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
	JSON.stringify({
		name,
		timestamp: "2026-12-04T10:00:00.000Z",
		source: "server",
		service_name: "bark",
		visitor_id: "",
		user_id: INSTALL,
		group_id: "",
		session_id: "",
		url: "",
		page_path: "",
		attributes,
		...extra,
	})

const LAUNCH = `${event("app_launched", { profiles: 2, address_bar: "TopBar", agent_control: true })}\n`

const traces = (service = "bark", spans = 1) =>
	JSON.stringify({
		resourceSpans: [
			{
				resource: {
					attributes: [
						{ key: "service.name", value: { stringValue: service } },
						{ key: "user.id", value: { stringValue: INSTALL } },
					],
				},
				scopeSpans: [
					{ spans: Array.from({ length: spans }, () => ({ name: "Browser.startProfile" })) },
				],
			},
		],
	})

const logs = (service = "bark") =>
	JSON.stringify({
		resourceLogs: [
			{
				resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
				scopeLogs: [
					{ logRecords: [{ body: { stringValue: "Could not write <userData>/layout.json" } }] },
				],
			},
		],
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
		expect((await handle(post(LAUNCH), env(), unreachable)).status).toBe(502)
	})

	it("forwards a batch to Maple's events with the key it keeps", async () => {
		const { sent, forward } = recorder()
		const response = await handle(post(LAUNCH), env(), forward)
		expect(response.status).toBe(202)
		expect(sent).toHaveLength(1)
		expect(sent[0]?.url).toBe("https://ingest.maple.dev/v1/events")
		const headers = new Headers(sent[0]?.init.headers)
		expect(headers.get("authorization")).toBe("Bearer maple_sk_secret")
		expect(headers.get("content-type")).toBe("application/x-ndjson")
		expect(headers.get("user-agent")).toBe("bark-events")
		expect(JSON.parse(String(sent[0]?.init.body))).toEqual(JSON.parse(LAUNCH))
	})

	it("forwards spans and logs to the same path at Maple", async () => {
		const { sent, forward } = recorder()
		expect((await handle(post(traces(), "/v1/traces"), env(), forward)).status).toBe(202)
		expect((await handle(post(logs(), "/v1/logs"), env(), forward)).status).toBe(202)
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
		expect((await handle(post(LAUNCH), limited, forward)).status).toBe(429)
		expect((await handle(post(LAUNCH), env({ MAPLE_INGEST_KEY: undefined }), forward)).status).toBe(503)
		expect(sent).toHaveLength(0)
	})

	it("forwards only Bark's events, with only what Bark says in them", async () => {
		const { sent, forward } = recorder()
		const batch = [
			event(
				"$identify",
				{},
				{ set: { version: "0.1.16", platform: "darwin" }, set_once: { first_version: "0.1.14" } },
			),
			event("command_used", { command: "OpenPalette", mode: "Search", query: "my secret" }),
			event("command_used", { command: "SetSearchEngine", engine: "Kagi" }),
			event("command_used", { command: "ClearBrowsingData", range: "LastDay" }),
			event("signup", { plan: "pro" }),
			event("app_launched", { address_bar: "https://bank.example/account" }),
			event("action_used", { action: "NewTab" }, { user_id: "someone@example.com" }),
			event("action_used", { action: "NewTab" }, { url: "https://bank.example" }),
			event("action_used", { action: "NewTab" }, { service_name: "other" }),
			"not json",
		].join("\n")
		expect((await handle(post(batch), env(), forward)).status).toBe(202)
		const lines = String(sent[0]?.init.body)
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line))
		expect(lines.map(({ name }) => name)).toEqual([
			"$identify",
			"command_used",
			"command_used",
			"command_used",
		])
		expect(lines[1].attributes).toEqual({ command: "OpenPalette", mode: "Search" })
		expect(lines[2].attributes).toEqual({ command: "SetSearchEngine", engine: "Kagi" })
		expect(lines[3].attributes).toEqual({ command: "ClearBrowsingData", range: "LastDay" })
	})

	it("forwards the daily count of who uses Bark, with nothing else in it", async () => {
		const { sent, forward } = recorder()
		const batch = event("app_active", { new_week: true, new_month: false, version: "0.1.19" })
		expect((await handle(post(batch), env(), forward)).status).toBe(202)
		expect(JSON.parse(String(sent[0]?.init.body)).attributes).toEqual({
			new_week: true,
			new_month: false,
		})
	})

	it("turns away a batch with nothing of Bark's in it", async () => {
		const { sent, forward } = recorder()
		expect((await handle(post("{}"), env(), forward)).status).toBe(400)
		expect((await handle(post(`${event("signup")}\n`), env(), forward)).status).toBe(400)
		expect((await handle(post(LAUNCH.repeat(1001)), env(), forward)).status).toBe(400)
		expect((await handle(post(traces("other"), "/v1/traces"), env(), forward)).status).toBe(400)
		expect((await handle(post(traces("bark", 5001), "/v1/traces"), env(), forward)).status).toBe(400)
		expect((await handle(post(logs("other"), "/v1/logs"), env(), forward)).status).toBe(400)
		expect((await handle(post(traces(), "/v1/logs"), env(), forward)).status).toBe(400)
		expect(sent).toHaveLength(0)
	})

	it("turns away a compressed body, which Bark never sends", async () => {
		const { sent, forward } = recorder()
		const request = new Request("https://events.barkbrowser.com/v1/events", {
			method: "POST",
			body: LAUNCH,
			headers: { "content-encoding": "gzip" },
		})
		expect((await handle(request, env(), forward)).status).toBe(415)
		expect(sent).toHaveLength(0)
	})
})
