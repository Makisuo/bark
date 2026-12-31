/** The Chrome Web Store's update service: the packages it serves, and which extensions have a newer one. */
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http"
import { readCrx, readZip } from "./crx.ts"

// The format compatibility target for the Chrome Web Store source.
const storeVersion = "160.0.8195.82"

/** The Web Store's update service, which answers with a package or sends it on to one. */
export const updateService = "https://clients2.google.com/service/update2/crx"

/** The Web Store's address of a package, for the Chrome version Bark's is. */
const packageUrl = (id: string) =>
	`${updateService}?response=redirect&acceptformat=crx2,crx3` +
	`&prodversion=${storeVersion}&x=${encodeURIComponent(`id=${id}&uc`)}`

interface Installed {
	readonly id: string
	readonly version: string
}

/** The address that says which of `installed` have a newer version. */
export const updatesUrl = (installed: ReadonlyArray<Installed>) =>
	`${updateService}?response=updatecheck&acceptformat=crx2,crx3&prodversion=${storeVersion}` +
	installed.map(({ id, version }) => `&x=${encodeURIComponent(`id=${id}&v=${version}&uc`)}`).join("")

/** How many extensions one address asks about, which keeps it well under what a server takes. */
const ASKED_AT_ONCE = 40

const APP = /<app\s[^>]*?\bappid="([a-p]{32})"[^>]*>\s*<updatecheck\s([^>]*)>/g
const attribute = (attributes: string, name: string) =>
	new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1]

/** The newer versions the update service's answer names, by extension. */
export const newerVersions = (answer: string): ReadonlyMap<string, string> =>
	new Map(
		[...answer.matchAll(APP)].flatMap(([, id = "", attributes = ""]) => {
			const version = attribute(attributes, "version")
			return attribute(attributes, "status") === "ok" && version !== undefined
				? [[id, version] as const]
				: []
		}),
	)

/** A package from the store, its signatures checked, before any of it is written. */
export interface StorePackage {
	/** The key its id is made from. */
	readonly publicKey: Uint8Array
	// BOUNDARY: the manifest as the store packed it.
	readonly manifest: unknown
	readonly entries: ReadonlyArray<{ readonly name: string; readonly data: Uint8Array }>
}

export interface WebStore {
	readonly newest: (
		installed: ReadonlyArray<Installed>,
	) => Effect.Effect<ReadonlyMap<string, string>, unknown>
	readonly download: (id: string) => Effect.Effect<StorePackage, unknown>
}

// The store is sent no trace id, as `outside-http.ts` says; this layer may not import that one.
const http = Layer.merge(
	NodeServices.layer,
	FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(HttpClient.TracerPropagationEnabled, false))),
)

const get = (url: string) => HttpClient.get(url).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk))

export const webStore: WebStore = {
	newest: (installed) =>
		Effect.forEach(
			Array.from({ length: Math.ceil(installed.length / ASKED_AT_ONCE) }, (_, index) =>
				installed.slice(index * ASKED_AT_ONCE, (index + 1) * ASKED_AT_ONCE),
			),
			(some) =>
				get(updatesUrl(some)).pipe(
					Effect.flatMap((response) => response.text),
					Effect.timeout("1 minute"),
					Effect.map(newerVersions),
				),
		).pipe(
			Effect.map((answers) => new Map(answers.flatMap((each) => [...each]))),
			Effect.provide(http),
		),
	download: (id) =>
		Effect.gen(function* () {
			const response = yield* get(packageUrl(id)).pipe(Effect.timeout("2 minutes"))
			const bytes = new Uint8Array(yield* response.arrayBuffer)
			const { crx, entries, manifest } = yield* Effect.try(() => {
				const crx = readCrx(bytes)
				const entries = readZip(crx.zip)
				const text = entries.find((entry) => entry.name === "manifest.json")?.data
				// BOUNDARY: the manifest as the store packed it.
				const manifest: unknown =
					text === undefined ? undefined : JSON.parse(new TextDecoder().decode(text))
				return { crx, entries, manifest }
			})
			if (crx.id !== id) return yield* Effect.fail(`The store sent ${crx.id} for ${id}`)
			return { publicKey: crx.publicKey, manifest, entries }
		}).pipe(Effect.provide(http)),
}
