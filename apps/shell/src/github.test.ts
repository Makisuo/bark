import { ConfigProvider, Effect, Layer, Tracer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { describe, expect, it } from "vitest"
import { folderItems, GitHub, repositoryOf, type SearchResults } from "./github.ts"

const result = (repo: string, number: number, draft = false): SearchResults["items"][number] => ({
	html_url: `https://github.com/${repo}/pull/${number}`,
	title: `PR ${number}`,
	number,
	repository_url: `https://api.github.com/repos/${repo}`,
	draft,
})

describe("repositoryOf", () => {
	it("gives owner/repo from the API's repository URL", () => {
		expect(repositoryOf("https://api.github.com/repos/effect-ts/effect")).toBe("effect-ts/effect")
	})
})

describe("folderItems", () => {
	it("lists the reviews asked of you before your own, each in GitHub's order", () => {
		const items = folderItems(
			{ items: [result("a/b", 3), result("a/b", 1)] },
			{ items: [result("c/d", 9, true), result("c/d", 4)] },
			new Set(),
		)
		expect(items.map((each) => [each.repository, each.number, each.role, each.draft])).toEqual([
			["a/b", 3, "Reviewer", false],
			["a/b", 1, "Reviewer", false],
			["c/d", 9, "Author", true],
			["c/d", 4, "Author", false],
		])
	})

	it("lists a pull request that is both yours and asks your review once, as a review", () => {
		const items = folderItems(
			{ items: [result("a/b", 2)] },
			{ items: [result("a/b", 2), result("a/b", 5)] },
			new Set(),
		)
		expect(items.map((each) => [each.number, each.role])).toEqual([
			[2, "Reviewer"],
			[5, "Author"],
		])
	})
})

describe("GitHub's request spans", () => {
	it("are named by the route and carry it as url.template, as the scrubbed URL no longer shows it", async () => {
		const spans: Array<Tracer.NativeSpan> = []
		const tracer = Tracer.make({
			span: (options) => {
				const span = new Tracer.NativeSpan(options)
				spans.push(span)
				return span
			},
		})
		const http = HttpClient.make((request) =>
			Effect.succeed(HttpClientResponse.fromWeb(request, new Response(JSON.stringify({ items: [] })))),
		)
		const github = Layer.effect(GitHub, GitHub.make).pipe(
			Layer.provide(Layer.mergeAll(Layer.succeed(HttpClient.HttpClient, http), NodeServices.layer)),
		)
		await Effect.runPromise(
			Effect.flatMap(Effect.service(GitHub), (service) => service.pullRequests).pipe(
				Effect.provide(
					Layer.mergeAll(
						github,
						ConfigProvider.layer(ConfigProvider.fromUnknown({ GH_TOKEN: "token" })),
					),
				),
				Effect.withTracer(tracer),
			),
		)
		const requests = spans.filter((span) => span.kind === "client")
		expect(requests.map((span) => [span.name, span.attributes.get("url.template")])).toEqual([
			["GET /search/issues", "/search/issues"],
			["GET /search/issues", "/search/issues"],
			["POST /graphql", "/graphql"],
		])
	})
})

describe("GitHub's checks", () => {
	/** The folder's items when GitHub answers the searches with one review and two of your own. */
	const read = (checks: Response) => {
		const http = HttpClient.make((request) => {
			const review = JSON.stringify(request.urlParams).includes("review-requested")
			const found = { items: review ? [result("a/b", 1)] : [result("a/b", 2), result("a/b", 3)] }
			return Effect.succeed(
				HttpClientResponse.fromWeb(
					request,
					request.method === "POST" ? checks : new Response(JSON.stringify(found)),
				),
			)
		})
		const github = Layer.effect(GitHub, GitHub.make).pipe(
			Layer.provide(Layer.mergeAll(Layer.succeed(HttpClient.HttpClient, http), NodeServices.layer)),
		)
		return Effect.runPromise(
			Effect.flatMap(Effect.service(GitHub), (service) => service.pullRequests).pipe(
				Effect.provide(
					Layer.mergeAll(
						github,
						ConfigProvider.layer(ConfigProvider.fromUnknown({ GH_TOKEN: "token" })),
					),
				),
				Effect.map((items) => items.map((each) => [each.number, each.failing])),
			),
		)
	}
	const checked = (number: number, state: string | null) => ({
		url: `https://github.com/a/b/pull/${number}`,
		commits: { nodes: [{ commit: { statusCheckRollup: state === null ? null : { state } } }] },
	})

	it("mark your own pull requests whose last commit fails, and no others", async () => {
		const nodes = [checked(2, "FAILURE"), checked(3, "PENDING")]
		expect(await read(new Response(JSON.stringify({ data: { search: { nodes } } })))).toEqual([
			[1, false],
			[2, true],
			[3, false],
		])
	})

	it("keep the marks of the rest when GitHub will not show one", async () => {
		const nodes = [null, checked(2, "FAILURE"), { ...checked(3, null), commits: { nodes: [null] } }]
		expect(await read(new Response(JSON.stringify({ data: { search: { nodes } } })))).toEqual([
			[1, false],
			[2, true],
			[3, false],
		])
	})

	it("leave the folder as it is when GitHub does not say", async () => {
		const items = [
			[1, false],
			[2, false],
			[3, false],
		]
		expect(await read(new Response("{}", { status: 403 }))).toEqual(items)
		expect(await read(new Response(JSON.stringify({ errors: [{ message: "scope" }] })))).toEqual(items)
	})
})
