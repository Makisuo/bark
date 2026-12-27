import type { UpdateState } from "@bark/protocol"
import { Context, Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { isLoopback, newestReleaseTag, PublishedReleases, RELEASES_REPO } from "./updates.ts"

/**
 * Stable checks and local test feeds bypass discovery. GitHub's latest link skips prereleases,
 * so opted-in copies look up the newest published build on each check. Only a numeric version tag
 * can change the path. The origin, repository and feed's name always come from Bark.
 */
export const resolveUpdateFeed = (feed: string, beta: boolean) => {
	const stable = { url: feed, beta: false }
	if (!beta || isLoopback(feed)) return Effect.succeed(stable)
	return HttpClient.get(`https://api.github.com/repos/${RELEASES_REPO}/releases?per_page=5`).pipe(
		Effect.flatMap(HttpClientResponse.filterStatusOk),
		Effect.flatMap(HttpClientResponse.schemaBodyJson(PublishedReleases)),
		Effect.timeout("15 seconds"),
		Effect.map((releases) => {
			const published = releases.filter((release) => !release.draft)
			const tag = newestReleaseTag(published.map((release) => release.tag_name))
			if (!published.find((release) => release.tag_name === tag)?.prerelease) return stable
			return { url: feed.replace("/latest/download/", `/download/${tag}/`), beta: true }
		}),
	)
}

export class Updater extends Context.Service<
	Updater,
	{
		readonly state: () => UpdateState
		readonly setBetaUpdates: (enabled: boolean) => void
		readonly check: () => void
		/** Restarts into the update. `covered` runs briefly once nothing the pages do is seen any more. */
		readonly restart: (covered?: Effect.Effect<void>) => void
		readonly onChange: (listener: () => void) => () => void
	}
>()("bark/Updater") {
	static readonly development = Layer.succeed(Updater, {
		state: () => ({ version: "dev", status: { _tag: "Idle" }, manual: false }),
		setBetaUpdates: () => {},
		check: () => {},
		restart: () => {},
		onChange: () => () => {},
	})
}
