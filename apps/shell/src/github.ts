/**
 * GitHub, for the Pull Requests live folder: the open pull requests you wrote and the ones waiting on your
 * review, read with GitHub's search API. It signs in as the GitHub CLI does: `GH_TOKEN` or `GITHUB_TOKEN`
 * when set, else `gh auth token`. Without either the folder shows its key. The token stays `Redacted`,
 * so it never shows in a log or a span.
 */
import type { LiveFolderItem, PullRequestRole } from "@bark/protocol"
import { Config, Context, Data, Effect, Exit, flow, Layer, Option, Redacted, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { OutsideHttp } from "./outside-http.ts"

/** There is no GitHub sign-in to read with, or GitHub refused the one there is. */
class GitHubSignedOut extends Data.TaggedError("GitHubSignedOut")<{}> {}

/** GitHub could not be reached, or answered with something other than pull requests. */
class GitHubUnavailable extends Data.TaggedError("GitHubUnavailable")<{ readonly message: string }> {}

/** What GitHub's issue search answers, as far as the folder needs it. */
const SearchResults = Schema.Struct({
	items: Schema.Array(
		Schema.Struct({
			html_url: Schema.String,
			title: Schema.String,
			number: Schema.Int,
			/** `https://api.github.com/repos/<owner>/<repo>`. */
			repository_url: Schema.String,
			draft: Schema.optionalKey(Schema.Boolean),
		}),
	),
})
export type SearchResults = typeof SearchResults.Type

/** `owner/repo` from the API's URL for the repository. */
export const repositoryOf = (apiUrl: string) => apiUrl.replace(/^https:\/\/api\.github\.com\/repos\//, "")

/**
 * What GitHub's GraphQL search answers about checks: a pull request's last commit, and how its checks went. It
 * gives `null` for one the token may not read.
 */
const CheckResults = Schema.Struct({
	data: Schema.Struct({
		search: Schema.Struct({
			nodes: Schema.Array(
				Schema.NullOr(
					Schema.Struct({
						url: Schema.String,
						commits: Schema.Struct({
							nodes: Schema.Array(
								Schema.NullOr(
									Schema.Struct({
										commit: Schema.Struct({
											/** Null for a commit nothing checks. */
											statusCheckRollup: Schema.NullOr(
												Schema.Struct({ state: Schema.String }),
											),
										}),
									}),
								),
							),
						}),
					}),
				),
			),
		}),
	}),
})

const itemsOf = (
	results: SearchResults,
	role: PullRequestRole,
	failing: ReadonlySet<string>,
): Array<LiveFolderItem> =>
	results.items.map((each) => ({
		url: each.html_url,
		title: each.title,
		repository: repositoryOf(each.repository_url),
		number: each.number,
		role,
		draft: each.draft ?? false,
		failing: failing.has(each.html_url),
	}))

/**
 * The folder's items: the reviews asked of you first, then your own, each as GitHub ordered them (most
 * recently updated first). A pull request in both is listed once, as a review. Your own whose address is in
 * `failing` have checks that fail.
 */
export const folderItems = (
	reviews: SearchResults,
	authored: SearchResults,
	failing: ReadonlySet<string>,
): Array<LiveFolderItem> => {
	const asked = itemsOf(reviews, "Reviewer", new Set())
	const seen = new Set(asked.map((each) => each.url))
	return [...asked, ...itemsOf(authored, "Author", failing).filter((each) => !seen.has(each.url))]
}

/** The searches the folder runs: open, not archived, most recently updated first. */
const QUERIES = {
	reviews: "is:pr is:open archived:false review-requested:@me",
	authored: "is:pr is:open archived:false author:@me",
}
const PER_PAGE = 50

/**
 * How the checks of your own went. Only GraphQL says: the issue search's `status:` reads commit statuses, and
 * not the checks GitHub Actions reports.
 */
const CHECKS_QUERY = `query($q: String!) { search(query: $q, type: ISSUE, first: ${PER_PAGE}) { nodes {
	... on PullRequest { url commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }
} } }`

/**
 * Where `gh` usually is. An app opened from the Finder does not get the shell's `PATH`, so these are
 * looked in too.
 */
const GH_PATHS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]

/** GitHub's issue search; a route with no user data in it, so it can name the request's span. */
const SEARCH_ROUTE = "/search/issues"

/** GitHub's GraphQL API, which names no user data either. */
const GRAPHQL_ROUTE = "/graphql"

/** How long the checks may take, tries and all, before the folder shows without them. */
const CHECKS_TIMEOUT = "5 seconds"
/** How long a request may take, each attempt, before it counts as failed (and is tried again). */
const REQUEST_TIMEOUT = "15 seconds"
/** How long a sign-in that worked is trusted before it is looked up again. */
const SIGN_IN_TTL = "1 hour"

/** A token set in the environment, as the GitHub CLI reads them: `GH_TOKEN` first, then `GITHUB_TOKEN`. */
const envToken = Config.Redacted("GH_TOKEN").pipe(
	Config.orElse(() => Config.Redacted("GITHUB_TOKEN")),
	Config.option,
)

export class GitHub extends Context.Service<GitHub>()("bark/GitHub", {
	make: Effect.gen(function* () {
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const http = (yield* HttpClient.HttpClient).pipe(
			HttpClient.mapRequest(
				flow(
					HttpClientRequest.prependUrl("https://api.github.com"),
					HttpClientRequest.setHeaders({
						Accept: "application/vnd.github+json",
						"X-GitHub-Api-Version": "2022-11-28",
					}),
				),
			),
			// Each attempt has its own budget; a dropped connection or a 5xx is tried again.
			HttpClient.timeout(REQUEST_TIMEOUT),
			HttpClient.retryTransient({ times: 2 }),
		)

		/** The GitHub CLI's token; empty when `gh` is missing or signed out. */
		const fromCli = spawner
			.string(
				ChildProcess.make("gh", ["auth", "token"], {
					env: { PATH: [process.env.PATH, ...GH_PATHS].filter(Boolean).join(":") },
					extendEnv: true,
				}),
			)
			.pipe(
				Effect.map((output) => output.trim()),
				Effect.orElseSucceed(() => ""),
			)

		const lookUpToken = Effect.gen(function* () {
			const fromEnv = yield* envToken
			if (Option.isSome(fromEnv)) return fromEnv.value
			const found = yield* fromCli
			if (found === "") return yield* new GitHubSignedOut()
			return Redacted.make(found)
		}).pipe(
			Effect.catchTag("ConfigError", () => Effect.fail(new GitHubSignedOut())),
			Effect.withSpan("GitHub.lookUpToken"),
		)

		/**
		 * The token, looked up once and kept for `SIGN_IN_TTL`. A failed lookup is not kept, so the next read
		 * looks again; `forgetToken` drops a kept one, when GitHub refuses it or the user asks.
		 */
		const [token, forgetToken] = yield* lookUpToken.pipe(
			Effect.cachedInvalidateWithTTL((exit) => (Exit.isSuccess(exit) ? SIGN_IN_TTL : 0)),
		)

		const decodeResults = HttpClientResponse.schemaJson(Schema.Struct({ body: SearchResults }))

		const decodeChecks = HttpClientResponse.schemaJson(Schema.Struct({ body: CheckResults }))

		const search = Effect.fn("GitHub.search")(
			function* (signedIn: Redacted.Redacted, query: string) {
				const response = yield* http
					.execute(
						HttpClientRequest.get(SEARCH_ROUTE).pipe(
							HttpClientRequest.setUrlParams({
								q: query,
								sort: "updated",
								order: "desc",
								per_page: PER_PAGE,
							}),
							HttpClientRequest.bearerToken(signedIn),
						),
					)
					.pipe(
						// The telemetry scrubber hides the URL's path and query, so the route names the span.
						Effect.provideService(
							HttpClient.SpanNameGenerator,
							(request) => `${request.method} ${SEARCH_ROUTE}`,
						),
						Effect.annotateSpans("url.template", SEARCH_ROUTE),
					)
				if (response.status === 401) return yield* new GitHubSignedOut()
				const { body } = yield* HttpClientResponse.filterStatusOk(response).pipe(
					Effect.flatMap(decodeResults),
				)
				return body
			},
			Effect.catchTags({
				HttpClientError: (error) => Effect.fail(new GitHubUnavailable({ message: error.message })),
				SchemaError: () =>
					Effect.fail(
						new GitHubUnavailable({ message: "GitHub answered with something unexpected" }),
					),
			}),
		)

		/**
		 * The addresses of your own pull requests whose checks fail. None when GitHub does not say (a token
		 * without the scope for it, a slow answer): the folder is worth showing without.
		 */
		const failingChecks = Effect.fn("GitHub.failingChecks")(
			function* (signedIn: Redacted.Redacted) {
				const response = yield* http
					.execute(
						HttpClientRequest.post(GRAPHQL_ROUTE).pipe(
							HttpClientRequest.bodyJsonUnsafe({
								query: CHECKS_QUERY,
								variables: { q: `${QUERIES.authored} sort:updated-desc` },
							}),
							HttpClientRequest.bearerToken(signedIn),
						),
					)
					.pipe(
						Effect.provideService(
							HttpClient.SpanNameGenerator,
							(request) => `${request.method} ${GRAPHQL_ROUTE}`,
						),
						Effect.annotateSpans("url.template", GRAPHQL_ROUTE),
					)
				const { body } = yield* HttpClientResponse.filterStatusOk(response).pipe(
					Effect.flatMap(decodeChecks),
				)
				return new Set(
					body.data.search.nodes.flatMap((each) =>
						each?.commits.nodes.some((last) =>
							["FAILURE", "ERROR"].includes(last?.commit.statusCheckRollup?.state ?? ""),
						)
							? [each.url]
							: [],
					),
				)
			},
			Effect.timeout(CHECKS_TIMEOUT),
			Effect.orElseSucceed(() => new Set<string>()),
		)

		/** The open pull requests you wrote and those waiting on your review. */
		const pullRequests = Effect.gen(function* () {
			const signedIn = yield* token
			const [reviews, authored, failing] = yield* Effect.all(
				[
					search(signedIn, QUERIES.reviews),
					search(signedIn, QUERIES.authored),
					failingChecks(signedIn),
				],
				{ concurrency: "unbounded" },
			)
			return folderItems(reviews, authored, failing)
		}).pipe(
			// A token GitHub refuses is dropped, so the next read looks for a new one.
			Effect.tapErrorTag("GitHubSignedOut", () => forgetToken),
			Effect.withSpan("GitHub.pullRequests"),
		)

		/** Whether a sign-in is there now, looking again even when one was found before. */
		const lookAgain = forgetToken.pipe(
			Effect.andThen(token),
			Effect.option,
			Effect.map(Option.isSome),
			Effect.withSpan("GitHub.lookAgain"),
		)

		return { pullRequests, lookAgain }
	}),
}) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(Layer.mergeAll(OutsideHttp, NodeServices.layer)),
	)
}
