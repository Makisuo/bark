import type { FeedbackReport } from "@bark/protocol/feedback"
import { describe, expect, it } from "vitest"
import { type ScreenshotStore, issueBody, jpegOf, tableCell, unmention } from "./feedback.ts"
import { type Env, handle } from "./proxy.ts"

/** A JPEG's first bytes, enough for `jpegOf`, as base64. */
const JPEG = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3))

const DIAGNOSTICS = {
	version: "0.1.27",
	platform: "darwin",
	arch: "arm64",
	osVersion: "25.6.0",
	electron: "40.0.0",
	chromium: "144.0.0",
	extensions: 4,
	profiles: 2,
}

const report = (overrides: Partial<FeedbackReport> = {}): FeedbackReport => ({
	kind: "Bug",
	title: "Folder snaps shut",
	details: "Drag a Today tab onto a folder.",
	diagnostics: DIAGNOSTICS,
	screenshot: null,
	...overrides,
})

/** Keeps what is put in it, as R2 would. */
const memoryStore = () => {
	const kept = new Map<string, Uint8Array>()
	const store: ScreenshotStore = {
		put: async (key, value) => {
			kept.set(key, value)
			return {}
		},
		get: async (key) => {
			const value = kept.get(key)
			return value === undefined ? null : { body: new Response(value).body ?? new ReadableStream() }
		},
	}
	return { kept, store }
}

const env = (store: ScreenshotStore, overrides: Partial<Env> = {}): Env => ({
	MAPLE_INGEST_KEY: "maple_sk_secret",
	MAPLE_ENDPOINT: "https://ingest.maple.dev",
	LIMITER: { limit: async () => ({ success: true }) },
	GITHUB_FEEDBACK_TOKEN: "github_pat_secret",
	FEEDBACK_REPO: "bark/bark",
	FEEDBACK_SCREENSHOTS: store,
	FEEDBACK_LIMITER: { limit: async () => ({ success: true }) },
	...overrides,
})

const post = (body: string) =>
	new Request("https://events.barkbrowser.com/v1/feedback", {
		method: "POST",
		body,
		headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" },
	})

/** Records the issues filed, and answers as GitHub does. */
const github = () => {
	const filed: Array<{ url: string; body: { title: string; body: string; labels: Array<string> } }> = []
	const forward = async (url: string, init: RequestInit) => {
		filed.push({ url, body: JSON.parse(String(init.body)) })
		return new Response(JSON.stringify({ html_url: "https://github.com/bark/bark/issues/7" }), {
			status: 201,
		})
	}
	return { filed, forward }
}

describe("feedback", () => {
	it("files a bug report as an issue labelled bug, and answers where it is", async () => {
		const { filed, forward } = github()
		const response = await handle(post(JSON.stringify(report())), env(memoryStore().store), forward)
		expect(response.status).toBe(201)
		expect(await response.json()).toEqual({ url: "https://github.com/bark/bark/issues/7" })
		expect(filed[0]?.url).toBe("https://api.github.com/repos/bark/bark/issues")
		expect(filed[0]?.body.title).toBe("Folder snaps shut")
		expect(filed[0]?.body.labels).toEqual(["feedback", "bug"])
		expect(filed[0]?.body.body).toContain("| Bark | 0.1.27 |")
	})

	it("files an idea labelled enhancement, without a screenshot it was sent with", async () => {
		const { kept, store } = memoryStore()
		const { filed, forward } = github()
		const idea = report({ kind: "Idea", diagnostics: null, screenshot: JPEG })
		expect((await handle(post(JSON.stringify(idea)), env(store), forward)).status).toBe(201)
		expect(filed[0]?.body.labels).toEqual(["feedback", "enhancement"])
		expect(filed[0]?.body.body).not.toContain("Screenshot")
		expect(kept.size).toBe(0)
	})

	it("keeps a bug report's screenshot and serves it back from the link in the issue", async () => {
		const { store } = memoryStore()
		const { filed, forward } = github()
		await handle(post(JSON.stringify(report({ screenshot: JPEG }))), env(store), forward)
		const link = /\((https:\/\/events\.barkbrowser\.com\/v1\/feedback\/screenshots\/[^)]+)\)/.exec(
			filed[0]?.body.body ?? "",
		)?.[1]
		expect(link).toBeDefined()
		const served = await handle(new Request(link ?? ""), env(store), forward)
		expect(served.status).toBe(200)
		expect(served.headers.get("content-type")).toBe("image/jpeg")
	})

	it("refuses a screenshot that is not a JPEG", async () => {
		const { forward, filed } = github()
		const png = report({ screenshot: btoa("\x89PNG\r\n") })
		expect((await handle(post(JSON.stringify(png)), env(memoryStore().store), forward)).status).toBe(400)
		expect(filed).toHaveLength(0)
	})

	it("refuses what is not a report, and a report with no title", async () => {
		const { forward, filed } = github()
		const store = memoryStore().store
		expect((await handle(post("{}"), env(store), forward)).status).toBe(400)
		expect((await handle(post(JSON.stringify(report({ title: "" }))), env(store), forward)).status).toBe(
			400,
		)
		expect(filed).toHaveLength(0)
	})

	it("answers 503 without a GitHub token, and 429 past the limit", async () => {
		const { forward } = github()
		const store = memoryStore().store
		const body = JSON.stringify(report())
		expect((await handle(post(body), env(store, { GITHUB_FEEDBACK_TOKEN: "" }), forward)).status).toBe(
			503,
		)
		const limited = env(store, { FEEDBACK_LIMITER: { limit: async () => ({ success: false }) } })
		expect((await handle(post(body), limited, forward)).status).toBe(429)
	})

	it("serves no screenshot by a name it did not give", async () => {
		const request = new Request("https://events.barkbrowser.com/v1/feedback/screenshots/../secret")
		expect((await handle(request, env(memoryStore().store), github().forward)).status).toBe(404)
	})
})

describe("unmention", () => {
	it("keeps what is typed from mentioning anyone on GitHub", () => {
		expect(unmention("cc @octocat")).not.toMatch(/@octocat/)
	})
})

describe("jpegOf", () => {
	it("reads a JPEG and nothing else", () => {
		expect(jpegOf(JPEG)).toBeDefined()
		expect(jpegOf("not base64!")).toBeUndefined()
	})
})

describe("issueBody", () => {
	it("says when no details were given", () => {
		expect(issueBody(report({ details: "  " }), null)).toContain("No details given")
	})

	it("keeps each diagnostic in its own cell and row", () => {
		const body = issueBody(
			report({ diagnostics: { ...DIAGNOSTICS, osVersion: "14.5 | x\n| Injected | row |" } }),
			null,
		)
		expect(body).toContain("| System | darwin 14.5 \\| x \\| Injected \\| row \\| (arm64) |")
		expect(body).not.toContain("\n| Injected")
	})
})

describe("tableCell", () => {
	it("escapes what would end a cell or a row, and mentions no one", () => {
		expect(tableCell("a|b\r\nc\nd @team")).toBe("a\\|b c d @\u200bteam")
		expect(tableCell(3)).toBe("3")
	})
})
