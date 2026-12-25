import { Effect, Layer, Tracer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { expect, it } from "vitest"
import { SearchSuggest } from "./search-suggest.ts"

it("asks the search engine with no trace id, and records no span", async () => {
	const spans: Array<string> = []
	const tracer = Tracer.make({
		span: (options) => {
			spans.push(options.name)
			return new Tracer.NativeSpan(options)
		},
	})
	const sent: Array<string> = []
	const http = HttpClient.make((request) => {
		sent.push(...Object.keys(request.headers))
		return Effect.succeed(
			HttpClientResponse.fromWeb(
				request,
				new Response(JSON.stringify(["dog", ["dog park", "dog bed"]])),
			),
		)
	})
	const suggest = Layer.effect(SearchSuggest, SearchSuggest.make).pipe(
		Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
	)
	const suggestions = await Effect.runPromise(
		SearchSuggest.use((service) => service.suggest({ _tag: "Google" }, "dog")).pipe(
			Effect.provide(suggest),
			Effect.withTracer(tracer),
		),
	)
	expect(suggestions).toEqual(["dog park", "dog bed"])
	expect(sent).toEqual(["accept"])
	expect(spans).toEqual([])
})
