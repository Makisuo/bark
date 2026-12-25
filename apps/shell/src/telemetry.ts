/**
 * How Bark is used, sent to Maple as product events (`MapleEvents`): which features are used, how big
 * browsers get and which versions run. What is sent is decided in `usage.ts`, and is never a page's
 * address or title or anything typed. Each install is a random id made on its first launch, with no
 * account behind it.
 *
 * Bark's own spans and logs go too (`TelemetryExport`), with the errors in them, so a failure on someone's
 * Mac can be seen: every string in them is scrubbed on the way out (`scrub.ts`). Both stop at once when
 * the user turns sharing off, what is still waiting included.
 *
 * One thing goes whatever the user chose, once they have: `app_active`, once a day, under a new random id
 * each time and with nothing else in it, so Maple can count how many people use Bark (`active.ts`).
 *
 * Nothing goes before the user has chosen (`consent.ts`): a first launch asks on the onboarding's welcome,
 * and the events recorded until then, what the install runs on among them, are held and sent once the user
 * chooses to share, or dropped. Spans and logs from before then are not sent at all.
 *
 * Both go to Bark's own proxy (`apps/events`), which adds Maple's ingest key, so no Bark carries it.
 * Only a release reports: run from the workspace nothing is sent unless `BARK_TELEMETRY=1`, and
 * `BARK_EVENTS_URL` sends elsewhere (a local `wrangler dev`). `BARK_TELEMETRY=0` turns it off anywhere,
 * and the user turns sharing off in Settings ▸ Privacy, which is kept in `telemetry.json`.
 */
import { Maple, MapleEvents } from "@maple-dev/effect-sdk/server"
import { Context, Effect, Layer, Option, Schedule, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { OtlpExporter } from "effect/observability"
import { randomUUID } from "node:crypto"
import { homedir, release } from "node:os"
import { join } from "node:path"
import { activeUsage, dayOf } from "./active.ts"
import { makeConsentGate } from "./consent.ts"
import { Engine } from "@bark/engine"
import { Desktop } from "@bark/engine/desktop"
import { noTraceIds } from "./outside-http.ts"
import { savedTelemetry } from "./saved.ts"
import { makeScrubText, scrubPayload } from "./scrub.ts"
import { Storage } from "./storage.ts"
import type { Usage } from "./usage.ts"

/** Bark's events proxy (`apps/events`), which posts on to Maple with the key. */
export const EVENTS_URL = process.env.BARK_EVENTS_URL ?? "https://events.barkbrowser.com"
/**
 * `MapleEvents` drops every event without a key, and sends the one it has. The proxy replaces it with
 * Maple's, so this only says the events are Bark's.
 */
const PROXY_KEY = "bark"

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))
const encodeJson = Schema.encodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

/** BOUNDARY: a request body as `fetch` takes it; only the forms the OTLP exporter sends are read. */
const bodyText = (body: unknown): string | undefined => {
	if (typeof body === "string") return body
	if (body instanceof Uint8Array || body instanceof ArrayBuffer) return new TextDecoder().decode(body)
	return undefined
}

/** BOUNDARY: the address `fetch` was given, as a string. */
const urlOf = (input: RequestInfo | URL) =>
	typeof input === "string" ? input : input instanceof URL ? input.href : input.url

/** What a dropped request answers, so the exporter carries on as if it had gone. */
const dropped = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } })

/** A `fetch` made from a function, as `FetchHttpClient.Fetch` takes it. */
const asFetch = (post: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) =>
	Object.assign(post, globalThis.fetch) satisfies typeof globalThis.fetch

/**
 * `layer` posting with `fetch`, built on its own. `FetchHttpClient.layer` keeps the context it is built in
 * and layers are shared by reference, so built with the rest it would hand this `fetch` to every other
 * client in Bark (GitHub's searches got the dropped `{}` and failed to decode).
 */
export const ownFetch = <A, E, R>(layer: Layer.Layer<A, E, R>, fetch: typeof globalThis.fetch) =>
	Layer.fresh(
		layer.pipe(Layer.provide(Layer.merge(Layer.succeed(FetchHttpClient.Fetch, fetch), noTraceIds))),
	)

/** Whether this Bark reports at all, the user's choice aside. */
const reports = (isPackaged: boolean) =>
	process.env.BARK_TELEMETRY !== "0" && (isPackaged || process.env.BARK_TELEMETRY === "1")

export class Telemetry extends Context.Service<Telemetry>()("bark/Telemetry", {
	make: Effect.gen(function* () {
		const storage = yield* Storage
		const desktop = yield* Desktop
		const file = join(desktop.path("userData"), savedTelemetry.name)
		const saved = savedTelemetry.read(yield* storage.load(file, savedTelemetry.readable))
		const installId = saved.installId ?? randomUUID()
		const version = desktop.version
		const engine = yield* Engine
		const on = reports(desktop.isPackaged)
		/** What is recorded, as Effects that send it, held until the user has chosen. */
		const gate = makeConsentGate<Effect.Effect<void>>({ asked: saved.asked, enabled: saved.enabled })
		const sharing = () => on && gate.sharing()
		const scrubText = makeScrubText({
			userData: desktop.path("userData"),
			app: desktop.resourcesPath,
			home: homedir(),
		})

		/** The events' `fetch`: nothing goes while sharing is off, what was waiting when it was turned off included. */
		const eventsFetch = asFetch((input, init) =>
			sharing() ? globalThis.fetch(input, init) : Promise.resolve(dropped()),
		)

		/**
		 * The `fetch` the trace and log exporter posts with: it scrubs each payload, and sends nothing while
		 * sharing is off, no metrics (Bark has none of its own) and no body it cannot read, so nothing leaves
		 * unscrubbed.
		 */
		const exportFetch = asFetch((input, init) => {
			if (!sharing() || urlOf(input).endsWith("/v1/metrics")) return Promise.resolve(dropped())
			const scrubbed = Option.flatMap(
				Option.flatMap(Option.fromUndefinedOr(bodyText(init?.body)), decodeJson),
				(payload) => encodeJson(scrubPayload(payload, scrubText)),
			)
			if (Option.isNone(scrubbed)) return Promise.resolve(dropped())
			return globalThis.fetch(input, { ...init, body: scrubbed.value })
		})

		const events = Context.get(
			yield* Layer.build(
				ownFetch(
					MapleEvents.layer({ serviceName: "bark", endpoint: EVENTS_URL, ingestKey: PROXY_KEY }),
					eventsFetch,
				),
			),
			MapleEvents.MapleEvents,
		)
		/** `app_active`'s own client: `eventsFetch` drops everything while sharing is off, and this goes anyway. */
		const activeEvents = Context.get(
			yield* Layer.build(
				ownFetch(
					MapleEvents.layer({ serviceName: "bark", endpoint: EVENTS_URL, ingestKey: PROXY_KEY }),
					globalThis.fetch,
				),
			),
			MapleEvents.MapleEvents,
		)
		const runFork = Effect.runForkWith(yield* Effect.context<never>())
		/** The UTC day `app_active` last went. */
		let active = saved.active

		/** Saves the choice. The version counts as seen only once the user has chosen, so an install is not lost. */
		const save = () => {
			const { asked, enabled } = gate.consent()
			return storage.save(
				file,
				savedTelemetry.write({
					installId,
					enabled,
					asked,
					version: asked ? version : saved.version,
					active,
				}),
			)
		}
		/**
		 * Says this Bark is open today, once a day, whether or not the user shares usage, but only once they
		 * have chosen. Under a new id each time, never the install's, so no two days can be put together.
		 */
		const countActive = Effect.suspend(() => {
			const today = dayOf(new Date())
			const usage = on && gate.consent().asked ? activeUsage(active, today) : undefined
			if (usage === undefined) return Effect.void
			active = today
			return Effect.andThen(
				save(),
				activeEvents.track(usage.name, { userId: randomUUID(), attributes: usage.attributes }),
			)
		})
		const track = (usage: Usage) =>
			events.track(usage.name, { userId: installId, attributes: usage.attributes })
		/** Sends what the gate lets through, in the order it was recorded. */
		const sendAll = (sends: ReadonlyArray<Effect.Effect<void>>) =>
			Effect.forEach(sends, (each) => each, { discard: true })

		yield* save()
		if (on) {
			// What the install runs on, kept on its person in Maple and replaced at each launch.
			const launched = Effect.gen(function* () {
				yield* events.identify(installId, {
					set: {
						version,
						platform: process.platform,
						arch: process.arch,
						os_version: release(),
						...engine.runtimeVersions,
					},
					setOnce: { first_version: version },
				})
				if (saved.version === null) yield* track({ name: "app_installed", attributes: { version } })
				else if (saved.version !== version)
					yield* track({ name: "app_updated", attributes: { from: saved.version, to: version } })
			})
			yield* sendAll(gate.offer(launched))
			yield* countActive
			// A browser stays open for days: each new day is counted as it comes.
			yield* countActive.pipe(
				Effect.repeat(Schedule.spaced("1 hour")),
				Effect.delay("1 hour"),
				Effect.forkScoped,
			)
		}

		// Events wait a few seconds to go in a batch: the quit waits for those still waiting.
		desktop.holdQuit(events.flush)
		desktop.holdQuit(activeEvents.flush)

		return {
			/** Whether this Bark reports at all, the user's choice aside. */
			reports: on,
			installId,
			version,
			exportFetch,
			/** Whether the user lets Bark share how it is used: never before they have chosen. */
			enabled: gate.sharing,
			/** Whether the user has chosen, on the onboarding's welcome or in Settings. */
			asked: () => gate.consent().asked,
			/**
			 * The user's choice, for good. On, what was held until they chose goes now; off, it is dropped and
			 * nothing more is sent.
			 */
			setEnabled: (next: boolean) => {
				const { asked, enabled } = gate.consent()
				if (asked && next === enabled) return
				const released = gate.decide(next)
				void runFork(Effect.andThen(save(), sendAll(released)).pipe(Effect.andThen(countActive)))
			},
			/**
			 * Sends the event, unless this Bark does not report or the user turned it off. Before the user has
			 * chosen it is held.
			 */
			record: (usage: Usage) => {
				if (on) void runFork(sendAll(gate.offer(track(usage))))
			},
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}

/**
 * Bark's spans and logs, exported to Maple through the proxy with `exportFetch`, which scrubs them.
 * Provided under every service that logs or traces, so what they do is sent; a Bark that does not report
 * exports nothing at all.
 */
export const TelemetryExport = Layer.unwrap(
	Effect.gen(function* () {
		const telemetry = yield* Telemetry
		const desktop = yield* Desktop
		if (!telemetry.reports) return Layer.empty
		const exporter = Maple.layer({
			serviceName: "bark",
			serviceVersion: telemetry.version,
			environment: desktop.isPackaged ? "production" : "development",
			endpoint: EVENTS_URL,
			ingestKey: PROXY_KEY,
			// The install the events are about, so its errors and its events read together.
			attributes: { "user.id": telemetry.installId },
			// Logs go in batches as the spans do, not every second.
			loggerExportInterval: "5 seconds",
			// Bark records no metrics, and `exportFetch` drops them: this keeps the exporter from waking for them.
			metricsExportInterval: "1 hour",
		}).pipe((layer) => ownFetch(layer, telemetry.exportFetch))
		// Spans and logs wait a few seconds to go in a batch: the quit waits for those still waiting.
		const flushOnQuit = Layer.effectDiscard(
			Effect.map(OtlpExporter.Flusher, (flusher) => desktop.holdQuit(flusher.flush)),
		)
		return flushOnQuit.pipe(Layer.provideMerge(exporter))
	}),
)
