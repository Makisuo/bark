/**
 * Sends what the feedback sheet holds (`@bark/protocol`'s `feedback.ts`) to Bark's events proxy
 * (`apps/events`), which files it as an issue with the GitHub token it keeps, so no Bark carries one.
 * It goes whether or not the user shares usage: they asked for it to, by sending it.
 */
import { FeedbackFiled, FeedbackReport } from "@bark/protocol"
import { Context, Data, Effect, Layer } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { OutsideHttp } from "./outside-http.ts"
import { EVENTS_URL } from "./telemetry.ts"

/** The proxy's route for feedback. */
const FEEDBACK_ROUTE = "/v1/feedback"
/** A report with a screenshot is a few hundred kilobytes; a send that takes longer than this is lost. */
const REQUEST_TIMEOUT = "30 seconds"

/** The report did not go: the proxy could not be reached, refused it, or answered with something else. */
class FeedbackNotSent extends Data.TaggedError("FeedbackNotSent")<{ readonly message: string }> {}

export class Feedback extends Context.Service<Feedback>()("bark/Feedback", {
	make: Effect.gen(function* () {
		// A lost response can mean the proxy already created an issue. Only retry on explicit user action.
		const http = (yield* HttpClient.HttpClient).pipe(HttpClient.timeout(REQUEST_TIMEOUT))
		const decodeFiled = HttpClientResponse.schemaBodyJson(FeedbackFiled)

		/** Files the report, and says where its issue is. */
		const send = Effect.fn("Feedback.send")(
			function* (report: FeedbackReport) {
				const request = yield* HttpClientRequest.post(`${EVENTS_URL}${FEEDBACK_ROUTE}`).pipe(
					HttpClientRequest.schemaBodyJson(FeedbackReport)(report),
				)
				const response = yield* http
					.execute(request)
					.pipe(Effect.flatMap(HttpClientResponse.filterStatusOk))
				return yield* decodeFiled(response)
			},
			Effect.catchTags({
				HttpClientError: (error) => Effect.fail(new FeedbackNotSent({ message: error.message })),
				HttpBodyError: () =>
					Effect.fail(new FeedbackNotSent({ message: "The report could not be written" })),
				SchemaError: () =>
					Effect.fail(
						new FeedbackNotSent({ message: "The proxy answered with something unexpected" }),
					),
			}),
		)

		return { send }
	}),
}) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(OutsideHttp))
}
