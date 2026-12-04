import { Context, Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { describe, expect, it } from "vitest"
import { ownFetch } from "./telemetry.ts"

/** A `fetch` that answers every request with its own name, so a test can tell which one was used. */
const answering = (name: string) =>
	Object.assign(async () => new Response(name), {
		preconnect: globalThis.fetch.preconnect,
	}) satisfies typeof globalThis.fetch

/** A service that keeps the `HttpClient` it was built with, as telemetry's exporter and GitHub do. */
const client = (key: string) => {
	const tag = Context.Service<{ readonly get: Effect.Effect<string> }>(key)
	const layer = Layer.effect(
		tag,
		Effect.map(HttpClient.HttpClient, (http) => ({
			get: http.get("https://example.com").pipe(
				Effect.flatMap((response) => response.text),
				Effect.orDie,
			),
		})),
	).pipe(Layer.provide(FetchHttpClient.layer))
	return { tag, layer }
}

describe("ownFetch", () => {
	it("keeps its fetch from the other clients built alongside it", async () => {
		const telemetry = client("Telemetry")
		const github = client("GitHub")
		const app = github.layer.pipe(
			Layer.provideMerge(ownFetch(telemetry.layer, answering("telemetry"))),
			Layer.provide(Layer.succeed(FetchHttpClient.Fetch, answering("plain"))),
		)
		const answers = await Effect.runPromise(
			Effect.all([
				Effect.flatMap(telemetry.tag, (each) => each.get),
				Effect.flatMap(github.tag, (each) => each.get),
			]).pipe(Effect.provide(app)),
		)
		expect(answers).toEqual(["telemetry", "plain"])
	})
})
