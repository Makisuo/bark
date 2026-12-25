import { LiveFolderId } from "@bark/protocol"
import { Deferred, Effect, Layer, Tracer } from "effect"
import { expect, it } from "vitest"
import { memoryBrowser, withBrowser } from "./engine/portable/test-browser.ts"
import { GitHub } from "./github.ts"
import { savedLiveFolders } from "./saved.ts"

/** A browser that records the names of its spans, and says when it asks GitHub. */
const traced = () => {
	const spans: Array<string> = []
	const asked = Deferred.makeUnsafe<void>()
	const tracer = Tracer.make({
		span: (options) => {
			spans.push(options.name)
			return new Tracer.NativeSpan(options)
		},
	})
	const gitHub = Layer.succeed(GitHub, {
		pullRequests: Effect.as(Deferred.succeed(asked, undefined), []),
		lookAgain: Effect.succeed(false),
	})
	const runtime = memoryBrowser({ gitHub }).pipe(Layer.provide(Layer.succeed(Tracer.Tracer, tracer)))
	return { spans, asked: Deferred.await(asked), runtime }
}

const folder = {
	id: LiveFolderId.make("folder-1"),
	source: "GitHubPullRequests" as const,
	name: "Pull Requests",
	collapsed: false,
	status: "Loading" as const,
	error: null,
	items: [],
}

it("records no span for live folders when there are none, as it looks every few minutes", () => {
	const { spans, runtime } = traced()
	return withBrowser(
		() =>
			Effect.gen(function* () {
				// The first look comes as maintenance starts.
				yield* Effect.sleep("50 millis")
				expect(spans).toContain("Browser.startMaintenance")
				expect(spans).not.toContain("Browser.fetchLiveFolders")
			}),
		{ runtime },
	)
})

it("reads a saved live folder at launch, under a span", () => {
	const { spans, asked, runtime } = traced()
	return withBrowser(
		() =>
			Effect.gen(function* () {
				yield* asked
				expect(spans).toContain("Browser.fetchLiveFolders")
			}),
		{ runtime, files: { [savedLiveFolders.name]: savedLiveFolders.write([folder]) } },
	)
})
