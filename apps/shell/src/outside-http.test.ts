import { ConfigProvider, Effect, Layer, Tracer } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { describe, expect, it } from "vitest"
import { BlockingLists } from "./blocking/content-blocking.ts"
import { Feedback } from "./feedback.ts"
import { GitHub } from "./github.ts"
import { OutsideHttp } from "./outside-http.ts"
import { ownFetch } from "./telemetry.ts"

type Fetch = typeof globalThis.fetch

/** Runs `use` in a span, with a `fetch` that sends nothing: the headers each request had, and the spans recorded. */
const sentBy = async <R>(
	layerWith: (fetch: Fetch) => Layer.Layer<R>,
	use: Effect.Effect<unknown, unknown, R>,
) => {
	const sent: Array<Array<string>> = []
	const spans: Array<string> = []
	const tracer = Tracer.make({
		span: (options) => {
			spans.push(options.kind)
			return new Tracer.NativeSpan(options)
		},
	})
	const fetch = Object.assign(
		async (_input: RequestInfo | URL, init?: RequestInit) => {
			sent.push([...new Headers(init?.headers).keys()])
			return new Response("{}")
		},
		{ preconnect: globalThis.fetch.preconnect },
	) satisfies Fetch
	await Effect.runPromise(
		use.pipe(
			Effect.ignore,
			Effect.withSpan("asking"),
			Effect.provide(layerWith(fetch)),
			Effect.withTracer(tracer),
			Effect.provideService(
				ConfigProvider.ConfigProvider,
				ConfigProvider.fromUnknown({ GH_TOKEN: "a token" }),
			),
		),
	)
	return { sent, spans }
}

/** The headers that carry a trace's id. */
const TRACE_IDS = ["traceparent", "tracestate", "b3"]

/** `layer`, with its requests given to `fetch`. */
const using =
	<R>(layer: Layer.Layer<R>) =>
	(fetch: Fetch) =>
		layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)))

describe("a request to an outside host", () => {
	const get = HttpClient.get("https://example.com/")
	const cases: ReadonlyArray<readonly [string, () => ReturnType<typeof sentBy>]> = [
		["the client itself", () => sentBy(using(OutsideHttp), get)],
		["a telemetry post", () => sentBy((fetch) => ownFetch(FetchHttpClient.layer, fetch), get)],
		[
			"a filter list",
			() =>
				sentBy(
					using(BlockingLists.layer),
					BlockingLists.use((lists) => lists.fetch("https://example.com/")),
				),
		],
		[
			"GitHub's pull requests",
			() =>
				sentBy(
					using(GitHub.layer),
					GitHub.use((gitHub) => gitHub.pullRequests),
				),
		],
		[
			"feedback",
			() =>
				sentBy(
					using(Feedback.layer),
					Feedback.use((feedback) =>
						feedback.send({
							kind: "Bug",
							title: "A title",
							details: "",
							diagnostics: null,
							screenshot: null,
						}),
					),
				),
		],
	]
	it.each(cases)("carries no trace id: %s", async (_name, run) => {
		const { sent, spans } = await run()
		expect(sent.length).toBeGreaterThan(0)
		expect(sent.flat().filter((name) => TRACE_IDS.includes(name))).toEqual([])
		// Bark still records the request for itself.
		expect(spans).toContain("client")
	})
})
