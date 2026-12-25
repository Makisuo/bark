/**
 * The HTTP client for what Bark asks of others: GitHub, the filter lists' hosts, the Chrome Web Store, its own
 * releases and events proxy. Effect's client adds its trace's id to every request (`traceparent`, `b3`), which
 * would let a host tie one Bark's requests together and says nothing it needs (docs/privacy-and-telemetry.md).
 * This one does not. Bark's own spans still record each request.
 */
import { Layer } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"

/** Sends no trace id with a request. A client keeps the context it is built in, so this goes under its layer. */
export const noTraceIds = Layer.succeed(HttpClient.TracerPropagationEnabled, false)

export const OutsideHttp = FetchHttpClient.layer.pipe(Layer.provide(noTraceIds))
