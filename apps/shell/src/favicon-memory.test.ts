import { Effect, Option, Tracer } from "effect"
import { describe, expect, it } from "vitest"
import { makeFaviconMemory } from "./favicon-memory.ts"

const github = "data:image/png;base64,R2l0SHVi"
const other = "data:image/png;base64,T3RoZXI="
const none = Option.none<string>()

const run = <A>(effect: Effect.Effect<A>) => Effect.runSync(effect)

describe("makeFaviconMemory", () => {
	it("keeps a page's icon through a reload, while its engine says it has none", () =>
		run(
			Effect.gen(function* () {
				const icons = yield* makeFaviconMemory()
				expect(yield* icons.resolve("https://github.com/", Option.some(github))).toEqual(
					Option.some(github),
				)
				// The new document commits: the engine says "no icon" until it has fetched the page's own.
				expect(yield* icons.resolve("https://github.com/", Option.some(""))).toEqual(
					Option.some(github),
				)
				expect(yield* icons.resolve("https://github.com/", none)).toEqual(Option.some(github))
			}),
		))

	it("shows another page of a site with the site's icon until its own comes", () =>
		run(
			Effect.gen(function* () {
				const icons = yield* makeFaviconMemory()
				yield* icons.resolve("https://github.com/", Option.some(github))
				expect(yield* icons.resolve("https://github.com/Makisuo/bark#readme", none)).toEqual(
					Option.some(github),
				)
				yield* icons.resolve("https://github.com/Makisuo/bark", Option.some(other))
				expect(yield* icons.recall("https://github.com/Makisuo/bark#top")).toEqual(Option.some(other))
				expect(yield* icons.recall("https://github.com/")).toEqual(Option.some(github))
			}),
		))

	it("shows no icon for a site it never saw one on, nor for a page that is not on the web", () =>
		run(
			Effect.gen(function* () {
				const icons = yield* makeFaviconMemory()
				yield* icons.resolve("https://github.com/", Option.some(github))
				expect(yield* icons.resolve("https://example.com/", none)).toEqual(none)
				expect(yield* icons.resolve("bark://settings", none)).toEqual(none)
				expect(yield* icons.resolve("https://example.com/", Option.some("data:,"))).toEqual(none)
			}),
		))

	it("is seeded by a restored tab's saved icon, without overriding one it saw", () =>
		run(
			Effect.gen(function* () {
				const icons = yield* makeFaviconMemory()
				yield* icons.seed("https://github.com/", Option.some(github))
				expect(yield* icons.resolve("https://github.com/", none)).toEqual(Option.some(github))
				yield* icons.seed("https://github.com/", Option.some(other))
				expect(yield* icons.recall("https://github.com/")).toEqual(Option.some(github))
			}),
		))

	it("shows an icon too large to keep, without keeping it", () =>
		run(
			Effect.gen(function* () {
				const icons = yield* makeFaviconMemory()
				const huge = `data:image/png;base64,${"A".repeat(256 * 1024)}`
				expect(yield* icons.resolve("https://huge.example/", Option.some(huge))).toEqual(
					Option.some(huge),
				)
				expect(yield* icons.recall("https://huge.example/")).toEqual(none)
			}),
		))

	it("lets the least recently used icons go past its capacity", () =>
		run(
			Effect.gen(function* () {
				// Each page keeps two entries: its own and its site's.
				const icons = yield* makeFaviconMemory(4)
				yield* icons.resolve("https://a.example/", Option.some(github))
				yield* icons.resolve("https://b.example/", Option.some(other))
				yield* icons.resolve("https://c.example/", Option.some(other))
				expect(yield* icons.recall("https://a.example/")).toEqual(none)
				expect(yield* icons.recall("https://b.example/")).toEqual(Option.some(other))
				expect(yield* icons.recall("https://c.example/")).toEqual(Option.some(other))
			}),
		))

	it("records no span for a page load, as each would be sent", () => {
		const spans: Array<string> = []
		const tracer = Tracer.make({
			span: (options) => {
				spans.push(options.name)
				return new Tracer.NativeSpan(options)
			},
		})
		run(
			Effect.gen(function* () {
				const icons = yield* makeFaviconMemory()
				spans.length = 0
				yield* icons.seed("https://github.com/", Option.some(github))
				// A load, as an engine says it: no icon as the document commits, then the page's own.
				yield* icons.resolve("https://github.com/", none)
				yield* icons.resolve("https://github.com/", Option.some(github))
			}).pipe(Effect.withTracer(tracer)),
		)
		expect(spans).toEqual([])
	})
})
