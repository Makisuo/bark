/**
 * The search engine's suggestions for the palette's text (`@bark/protocol`'s `search-suggestions.ts`),
 * fetched from its OpenSearch suggestion address. A slow, failed or strange answer is no suggestions: the
 * palette never waits on them. Only the address is sent, with no cookies. Nothing is traced: a traced request
 * carries its trace's id to the search engine, and every pause in typing would send telemetry.
 */
import { type SearchEngine, suggestionsFrom, suggestionsUrl } from "@bark/protocol"
import { Context, Effect, Layer } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { OutsideHttp } from "./outside-http.ts"

/** How long an answer is waited for before the palette goes without. */
const REQUEST_TIMEOUT = "1500 millis"

export class SearchSuggest extends Context.Service<SearchSuggest>()("bark/SearchSuggest", {
	make: Effect.gen(function* () {
		const http = (yield* HttpClient.HttpClient).pipe(
			HttpClient.filterStatusOk,
			HttpClient.timeout(REQUEST_TIMEOUT),
		)

		/** What `engine` suggests for `text`, up to `MAX_SEARCH_SUGGESTIONS`; none when it cannot say. */
		const suggest = Effect.fnUntraced(function* (engine: SearchEngine, text: string) {
			const url = suggestionsUrl(engine, text)
			if (url === null) return []
			return yield* http.execute(HttpClientRequest.get(url, { acceptJson: true })).pipe(
				Effect.flatMap((response) => response.json),
				Effect.map((answer) => suggestionsFrom(answer, text)),
				// `HttpClient.timeout` bounds the headers; this bounds the body too.
				Effect.timeout(REQUEST_TIMEOUT),
				Effect.orElseSucceed((): Array<string> => []),
			)
		}, Effect.withTracerEnabled(false))

		return { suggest }
	}),
}) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(OutsideHttp))

	/** Suggestions from a table, for tests: the text's, or none. */
	static readonly answering = (table: Readonly<Record<string, ReadonlyArray<string>>>) =>
		Layer.succeed(this, {
			suggest: (_engine: SearchEngine, text: string) =>
				Effect.succeed([...(Object.hasOwn(table, text) ? (table[text] ?? []) : [])]),
		})
}
