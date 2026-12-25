/**
 * The icons a profile's pages last showed, by page and by site, so a tab keeps its icon while a page loads.
 * An engine says "no icon" as each document commits (so a tab never keeps the icon of the site it left)
 * and says the page's own icon only once it has fetched it: taken as it comes, a reload would flash the
 * placeholder letter between the two. With this, "no icon" means the icon last seen on that page, else on
 * its site, and only a page of a site never seen with one goes without.
 *
 * In memory, one per profile: an Effect `Cache` that lets the least recently used icons go past its
 * capacity. An icon past `MAX_ICON_CHARS` is not kept, so the whole stays within a bound.
 */
import { Cache, Cause, Data, Effect, Option } from "effect"

const CAPACITY = 2000
const MAX_ICON_CHARS = 128 * 1024

/** What an icon is kept under: the page, without its fragment, and its site. */
type IconKey = Data.TaggedEnum<{
	Page: { readonly url: string }
	Site: { readonly origin: string }
}>
const IconKey = Data.taggedEnum<IconKey>()

export interface FaviconMemory {
	/** Keeps `icon` for `page` and its site, as a restored tab saved it, unless either has one kept already. */
	readonly seed: (page: string, icon: Option.Option<string>) => Effect.Effect<void>
	/** The icon `page` last showed, else the one its site last showed. */
	readonly recall: (page: string) => Effect.Effect<Option.Option<string>>
	/**
	 * The icon a tab on `page` shows when its engine says `arrived`: that icon, kept for the page and its
	 * site, or for none the one recalled for the page.
	 */
	readonly resolve: (page: string, arrived: Option.Option<string>) => Effect.Effect<Option.Option<string>>
}

/** The keys of a web page; none for a page that is not on the web, whose icon is the engine's alone. */
const keysOf = (page: string): Option.Option<readonly [page: IconKey, site: IconKey]> =>
	Option.liftPredicate(page, URL.canParse).pipe(
		Option.map((text) => new URL(text)),
		Option.filter((url) => url.protocol === "https:" || url.protocol === "http:"),
		Option.map((url) => {
			url.hash = ""
			return [IconKey.Page({ url: url.href }), IconKey.Site({ origin: url.origin })] as const
		}),
	)

/** An icon worth keeping: one that shows something, and not so large it crowds the others out. */
const keepable = (icon: Option.Option<string>) =>
	Option.filter(icon, (each) => each !== "" && each !== "data:," && each.length <= MAX_ICON_CHARS)

export const makeFaviconMemory = Effect.fn("makeFaviconMemory")(function* (capacity: number = CAPACITY) {
	const cache = yield* Cache.make<IconKey, string, Cause.NoSuchElementError>({
		capacity,
		// Icons are only ever set: a key never set has none.
		lookup: () => Effect.fail(new Cause.NoSuchElementError()),
	})

	const remember = (page: string, icon: string) =>
		Option.match(keysOf(page), {
			onNone: () => Effect.void,
			onSome: ([pageKey, siteKey]) =>
				Cache.set(cache, siteKey, icon).pipe(Effect.andThen(Cache.set(cache, pageKey, icon))),
		})

	// Untraced, all three: a page load asks a few times, of memory alone, and each span would be sent.
	const recall = Effect.fnUntraced(function* (page: string) {
		const keys = keysOf(page)
		if (Option.isNone(keys)) return Option.none<string>()
		const [pageKey, siteKey] = keys.value
		const own = yield* Cache.getSuccess(cache, pageKey)
		return Option.isSome(own) ? own : yield* Cache.getSuccess(cache, siteKey)
	})

	const seed = Effect.fnUntraced(function* (page: string, icon: Option.Option<string>) {
		const keys = keysOf(page)
		const saved = keepable(icon)
		if (Option.isNone(keys) || Option.isNone(saved)) return
		const [pageKey, siteKey] = keys.value
		if ((yield* Cache.has(cache, pageKey)) || (yield* Cache.has(cache, siteKey))) return
		yield* remember(page, saved.value)
	})

	const resolve = Effect.fnUntraced(function* (
		page: string,
		arrived: Option.Option<string>,
	) {
		const shown = Option.filter(arrived, (icon) => icon !== "" && icon !== "data:,")
		if (Option.isNone(shown)) return yield* recall(page)
		if (Option.isSome(keepable(shown))) yield* remember(page, shown.value)
		return shown
	})

	return { seed, recall, resolve } satisfies FaviconMemory
})
