/**
 * Feedback from Bark's feedback sheet (`@bark/protocol/feedback`), filed as a GitHub issue with the token
 * this Worker keeps (`GITHUB_FEEDBACK_TOKEN`), so no Bark carries one. A bug report's screenshot is kept in
 * R2 (`FEEDBACK_SCREENSHOTS`) under a random name and served from here, so the issue can show it.
 *
 * Anyone can post here, so a report is decoded as anything from anyone: only `FeedbackReport`'s fields,
 * only a JPEG for a screenshot, only a few from one address in a minute (`FEEDBACK_LIMITER`), and what is
 * typed cannot mention anyone on GitHub.
 */
import { FeedbackReport } from "@bark/protocol/feedback"
import { Option, Schema } from "effect"

/** What of R2 the screenshots need, which an `R2Bucket` is. */
export interface ScreenshotStore {
	readonly put: (
		key: string,
		value: Uint8Array,
		options: { readonly httpMetadata: { readonly contentType: string } },
	) => Promise<object | null>
	readonly get: (key: string) => Promise<{ readonly body: ReadableStream } | null>
}

export interface FeedbackEnv {
	/** A fine-grained token that can only create issues on `FEEDBACK_REPO`: `wrangler secret put GITHUB_FEEDBACK_TOKEN`. */
	readonly GITHUB_FEEDBACK_TOKEN?: string
	/** `owner/repo`, where reports are filed. */
	readonly FEEDBACK_REPO: string
	readonly FEEDBACK_SCREENSHOTS: ScreenshotStore
	readonly FEEDBACK_LIMITER: RateLimit
}

/** Where the shell posts a report. */
export const FEEDBACK_PATH = "/v1/feedback"
/** Where a report's screenshot is served from, followed by its name. */
export const SCREENSHOT_PATH = "/v1/feedback/screenshots/"
/** A report with its screenshot is well under this. */
export const MAX_FEEDBACK_BYTES = 4 * 1024 * 1024

const SCREENSHOT_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/

const decodeReport = Schema.decodeUnknownOption(Schema.fromJsonString(FeedbackReport))

/** BOUNDARY: a report's JSON, from anyone. The report, or nothing when it is not one. */
const feedbackReport = (text: string): Option.Option<FeedbackReport> => decodeReport(text)

/** A JPEG's bytes from base64, or `undefined` when it is not base64 or not a JPEG. */
export const jpegOf = (base64: string): Uint8Array | undefined => {
	try {
		const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
		return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? bytes : undefined
	} catch {
		return undefined
	}
}

/** Text that cannot mention a person or a team on GitHub: a zero-width space after every `@`. */
export const unmention = (text: string) => text.replaceAll("@", "@​")

/**
 * A value as one cell of a Markdown table: a `|` would end the cell and a line break the row, so the one is
 * escaped and the other made a space; and, as anywhere in the issue, no `@` mentions anyone.
 */
export const tableCell = (value: string | number) =>
	unmention(String(value))
		.replaceAll("|", "\\|")
		.replace(/\r\n|\r|\n/g, " ")

/**
 * Notes that `upstream` could not be reached, by the failure's name alone (`TypeError`, `TimeoutError`):
 * never the request, which carries what Bark sent or a person wrote. The Worker keeps no logs
 * (`wrangler.jsonc`), so this shows only to someone watching `wrangler tail`.
 * BOUNDARY: a rejected `fetch` may reject with anything.
 */
export const unreachable = (upstream: string) => (error: unknown) => {
	console.warn(`${upstream} could not be reached: ${error instanceof Error ? error.name : "not an Error"}`)
	return undefined
}

/** The issue's body: what was written, the screenshot, and what Bark runs on. */
export const issueBody = (report: FeedbackReport, screenshotUrl: string | null) => {
	const details = report.details.trim() === "" ? "_No details given._" : unmention(report.details)
	const sections = [details]
	if (screenshotUrl !== null) sections.push(`### Screenshot\n\n![Screenshot of the tab](${screenshotUrl})`)
	const { diagnostics } = report
	if (diagnostics !== null)
		sections.push(
			[
				"### Diagnostics",
				"",
				"| | |",
				"| --- | --- |",
				`| Bark | ${tableCell(diagnostics.version)} |`,
				`| System | ${tableCell(`${diagnostics.platform} ${diagnostics.osVersion} (${diagnostics.arch})`)} |`,
				`| Electron | ${tableCell(diagnostics.electron)} |`,
				`| Chromium | ${tableCell(diagnostics.chromium)} |`,
				`| Extensions | ${tableCell(diagnostics.extensions)} |`,
				`| Profiles | ${tableCell(diagnostics.profiles)} |`,
			].join("\n"),
		)
	sections.push("<sub>Sent from Bark's feedback sheet.</sub>")
	return sections.join("\n\n")
}

const GitHubIssue = Schema.Struct({ html_url: Schema.String })
const decodeIssue = Schema.decodeUnknownOption(Schema.fromJsonString(GitHubIssue))

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

/** Serves a report's screenshot, by the random name it was kept under. */
export const serveScreenshot = async (name: string, env: FeedbackEnv): Promise<Response> => {
	if (!SCREENSHOT_NAME.test(name)) return new Response("Not found", { status: 404 })
	const object = await env.FEEDBACK_SCREENSHOTS.get(`screenshots/${name}`)
	if (object === null) return new Response("Not found", { status: 404 })
	return new Response(object.body, {
		headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000, immutable" },
	})
}

/** Files the report as an issue, and answers where it is. */
export const fileFeedback = async (
	text: string,
	origin: string,
	env: FeedbackEnv,
	forward: (url: string, init: RequestInit) => Promise<Response>,
): Promise<Response> => {
	const token = env.GITHUB_FEEDBACK_TOKEN ?? ""
	if (token === "") return new Response("Not configured", { status: 503 })
	const decoded = feedbackReport(text)
	if (Option.isNone(decoded)) return new Response("Not a report", { status: 400 })
	const report = decoded.value
	let screenshotUrl: string | null = null
	// Only a bug report carries a picture; one on an idea is left out.
	if (report.kind === "Bug" && report.screenshot !== null) {
		const jpeg = jpegOf(report.screenshot)
		if (jpeg === undefined) return new Response("Not a report", { status: 400 })
		const name = `${crypto.randomUUID()}.jpg`
		await env.FEEDBACK_SCREENSHOTS.put(`screenshots/${name}`, jpeg, {
			httpMetadata: { contentType: "image/jpeg" },
		})
		screenshotUrl = `${origin}${SCREENSHOT_PATH}${name}`
	}
	const issue = await forward(`https://api.github.com/repos/${env.FEEDBACK_REPO}/issues`, {
		method: "POST",
		headers: {
			accept: "application/vnd.github+json",
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
			"user-agent": "bark-events",
			"x-github-api-version": "2022-11-28",
		},
		body: JSON.stringify({
			title: unmention(report.title.trim()),
			body: issueBody(report, report.kind === "Bug" ? screenshotUrl : null),
			labels: ["feedback", report.kind === "Bug" ? "bug" : "enhancement"],
		}),
	}).catch(unreachable("GitHub"))
	if (issue === undefined) return new Response("GitHub could not be reached", { status: 502 })
	if (!issue.ok) {
		// Its status alone: GitHub's answer may quote the issue back.
		console.warn(`GitHub refused the issue: ${issue.status}`)
		return new Response("GitHub refused the issue", { status: 502 })
	}
	const filed = decodeIssue(await issue.text())
	if (Option.isNone(filed))
		return new Response("GitHub answered with something unexpected", { status: 502 })
	return json(201, { url: filed.value.html_url })
}
