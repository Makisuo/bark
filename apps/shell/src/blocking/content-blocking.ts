/**
 * Bark's own ad and tracker blocking (`docs/content-blocking.md`): whether it is on, each profile's paused
 * sites, the optional lists and their downloaded copies, kept in `content-blocking.json` in the browser's
 * folder (a Private profile's pauses in memory alone), and the rules made of them, which every engine's
 * pages are given (`Engine.setContentRules`) as it starts and again whenever any of it changes.
 */
import { type ContentRules, Engine } from "@bark/engine"
import { Desktop } from "@bark/engine/desktop"
import type { ContentBlocking as ContentBlockingState } from "@bark/protocol"
import { Clock, Context, Data, Effect, Layer, Option, PubSub, Schema, Semaphore, Stream } from "effect"
import { FetchHttpClient, HttpClient, type HttpClientError, HttpClientResponse } from "effect/http"
import { join } from "node:path"
import { wholly } from "../recovery.ts"
import { Storage } from "../storage.ts"
import { BUNDLED_DOMAINS } from "./bundled-list.ts"
import { siteOf } from "../link-sites.ts"
import { OutsideHttp } from "../outside-http.ts"
import { EMPTY_LIST, type FilterList, listedIn, mergeLists, parseFilterList, ruleCount } from "./filters.ts"
import { blockingScripts } from "./page-script.ts"
import { BLOCKING_SUBSCRIPTIONS, CHECK_EVERY, dueSubscriptions } from "./subscriptions.ts"

/** Whether blocking is on until the person chooses. */
const BLOCKING_ON_BY_DEFAULT = true

/**
 * A domain the engine smoke run (`BARK_TRIAL_SMOKE`) blocks besides the lists', which Chromium resolves to
 * this machine, so the run checks blocking without the network (`engine/trial/pages.ts`).
 */
export const TRIAL_TRACKER = "bark-tracker.localhost"

/** The site of the smoke run's blocking page, which the rules below apply to and nothing else. */
export const TRIAL_SITE = "bark-blocking.localhost"

/**
 * Rules the smoke run adds for its blocking page, one of each kind the page script applies, so each engine
 * runs them in a real page (`checkContentBlocking`).
 */
const TRIAL_RULES = [
	"##.bark-everywhere",
	"#@#.bark-everywhere",
	"#@#.bark-site-kept",
	...[
		// A selector `closest` cannot read, before the rules after it.
		"##.bark-up:upward(>>)",
		"##.bark-ad",
		"##.bark-site-kept",
		"##.bark-kept",
		"#@#.bark-kept",
		"##+js(set-constant, barkFlag.on, false)",
		"##+js(set-constant, barkRoot.a, false)",
		"##+js(set-constant, barkRoot.b, false)",
		"##+js(json-prune, ad)",
		"##+js(json-prune, tracker)",
		"##+js(no-setTimeout-if, !/keep/)",
		"##.bark-card:has-text(Sponsored)",
		// A combinator after a procedural step: what is beside the element it picked.
		"##.bark-card:has-text(News) + .bark-next",
		"##.bark-card:has-text(Sponsored) ~ .bark-later > .bark-inner",
		"##.bark-wide:style(width: 7px !important)",
		"##.bark-wide:style(height: 6px !important)",
		'##:xpath(//p[@id="bark-x"])',
	].map((rule) => TRIAL_SITE + rule),
	"!#if env_firefox",
	`${TRIAL_SITE}##.bark-firefox`,
	"!#else",
	`${TRIAL_SITE}##.bark-else`,
	"!#endif",
].join("\n")

const SettingsJson = Schema.fromJsonString(
	Schema.Struct({
		/** Missing until the person chooses: `BLOCKING_ON_BY_DEFAULT`. */
		enabled: Schema.optionalKey(Schema.Boolean),
		/** The sites, with their subdomains, whose pages are not blocked, by profile. */
		paused: Schema.Record(Schema.String, Schema.Array(Schema.String)),
		/** The optional lists that are on, by id. */
		lists: Schema.Array(Schema.String),
		/** When each list's copy was downloaded, in ms since the epoch. */
		fetched: Schema.Record(Schema.String, Schema.Finite),
		/** The lists whose last download failed. */
		failed: Schema.optionalKey(Schema.Array(Schema.String)),
	}),
)
type Settings = typeof SettingsJson.Type
const decodeSettings = Schema.decodeUnknownOption(SettingsJson)
const encodeSettings = Schema.encodeSync(SettingsJson)
/** A saved selection, including an empty one, always takes precedence. */
const DEFAULT_SETTINGS: Settings = { paused: {}, lists: ["easylist", "easyprivacy"], fetched: {} }

/** `content-blocking.json`, in the browser's folder: one for every profile, with each one's pauses. */
const savedContentBlocking = {
	name: "content-blocking.json",
	read: (text: string | undefined): Settings =>
		Option.getOrElse(decodeSettings(text), () => DEFAULT_SETTINGS),
	readable: wholly(decodeSettings),
	write: encodeSettings,
}

/** A list's download that Bark does not take: not over HTTPS, or too large. */
class ListRefused extends Data.TaggedError("ListRefused")<{ readonly reason: string }> {}

/** The most a list may be: the largest Bark offers is a few megabytes. */
const MAX_LIST_BYTES = 20 * 1024 * 1024

/** A list's body, read as it arrives and given up on past `MAX_LIST_BYTES`. */
const listText = (response: HttpClientResponse.HttpClientResponse) =>
	response.stream.pipe(
		Stream.runFoldEffect(
			() => ({ size: 0, parts: new Array<Uint8Array>() }),
			(read, part) =>
				read.size + part.length > MAX_LIST_BYTES
					? Effect.fail(new ListRefused({ reason: `over ${MAX_LIST_BYTES} bytes` }))
					: Effect.succeed({ size: read.size + part.length, parts: [...read.parts, part] }),
		),
		Effect.map(({ parts }) => new TextDecoder().decode(Buffer.concat(parts))),
	)

/** How many redirects a list's download follows. */
const MAX_REDIRECTS = 5

/**
 * Downloads a list's text, over HTTPS at every hop; the service's seam for tests. Bark follows the
 * redirects itself, so it checks each address before asking for it: a list is never fetched in the clear.
 */
export class BlockingLists extends Context.Service<BlockingLists>()("bark/BlockingLists", {
	make: Effect.gen(function* () {
		const http = (yield* HttpClient.HttpClient).pipe(HttpClient.retryTransient({ times: 2 }))
		const follow = (
			url: string,
			hops: number,
		): Effect.Effect<
			HttpClientResponse.HttpClientResponse,
			HttpClientError.HttpClientError | ListRefused
		> =>
			Effect.gen(function* () {
				if (!url.startsWith("https://"))
					return yield* new ListRefused({ reason: `not HTTPS: ${url}` })
				const response = yield* http.get(url)
				if (response.status >= 200 && response.status < 300) return response
				const to = response.headers["location"]
				if (response.status < 300 || response.status >= 400 || to === undefined)
					return yield* new ListRefused({ reason: `status ${response.status}` })
				if (hops === 0) return yield* new ListRefused({ reason: `over ${MAX_REDIRECTS} redirects` })
				// A redirect to no address (`https://[`) is refused, not let throw.
				const next = yield* Effect.try({
					try: () => new URL(to, url).href,
					catch: () => new ListRefused({ reason: `a redirect to no address: ${to}` }),
				})
				return yield* follow(next, hops - 1)
			})
		return {
			fetch: (url: string) =>
				follow(url, MAX_REDIRECTS).pipe(
					Effect.flatMap(listText),
					Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
					Effect.timeout("60 seconds"),
					Effect.asSome,
					Effect.catch((error) =>
						Effect.as(
							Effect.logWarning(`Could not download ${url}`, error),
							Option.none<string>(),
						),
					),
				),
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(OutsideHttp))
	/** Lists that never download, for a host under test. */
	static readonly offline = Layer.succeed(this, { fetch: () => Effect.succeedNone })
}

/**
 * Whether a download reads as a filter list: not a web page (an error page served with 200), with rules,
 * and with a list's header or too many rules to be anything else.
 */
const readsAsList = (text: string, list: FilterList) => {
	const rules = ruleCount(list)
	return (
		!/^\s*</.test(text) &&
		rules > 0 &&
		(/^\s*(\[Adblock|! Title:)/m.test(text.slice(0, 4096)) || rules >= 1000)
	)
}

/** The profile a page is in, as blocking keeps its pauses: a Private one's are never written. */
interface BlockingProfile {
	readonly id: string
	readonly private: boolean
}

/** The page's host, where it is a site blocking applies to; `null` for any other page. */
export const blockingHostOf = (url: string): string | null => {
	const parsed = URL.parse(url)
	return parsed === null || !/^https?:$/.test(parsed.protocol) || parsed.hostname === ""
		? null
		: parsed.hostname.toLowerCase()
}

/**
 * The list Bark ships, read once a process. It is bare domains, one a line (`scripts/blocklist.ts`), so it
 * needs none of the filter parser.
 */
let bundledRead: FilterList | undefined
const bundledList = () => {
	if (bundledRead !== undefined) return bundledRead
	const domains: FilterList = {
		...EMPTY_LIST,
		blocked: new Set(BUNDLED_DOMAINS.split("\n").filter((each) => each !== "")),
	}
	bundledRead =
		process.env.BARK_TRIAL_SMOKE === "1"
			? mergeLists([domains, parseFilterList(`${TRIAL_TRACKER}\n${TRIAL_RULES}\n/ads/cbr.js$script`)])
			: domains
	return bundledRead
}

export class ContentBlocking extends Context.Service<ContentBlocking>()("bark/ContentBlocking", {
	make: Effect.gen(function* () {
		const engine = yield* Engine
		const storage = yield* Storage
		const lists = yield* BlockingLists
		const desktop = yield* Desktop
		const folder = join(desktop.path("userData"), "content-blocking")
		const settingsFile = join(desktop.path("userData"), savedContentBlocking.name)
		const listFile = (id: string) => join(folder, "lists", `${id}.txt`)
		let settings = savedContentBlocking.read(
			yield* storage.load(settingsFile, savedContentBlocking.readable),
		)
		const bundled = bundledList()
		/** Each optional list's copy, read, by id: read after launch (`readCopies`), off its way. */
		const copies = new Map<string, FilterList>()
		const bundledHosts = [...bundled.blocked]
		/** Whether the copies are still to be read: the rules until then are provisional. */
		let reading = settings.lists.length > 0
		/** A Private profile's pauses, by profile, which go when its window closes (`forgetPrivate`). */
		const privatePaused = new Map<string, ReadonlyArray<string>>()
		let updating = false
		const changed = yield* PubSub.unbounded<void>()

		const enabled = () => settings.enabled ?? BLOCKING_ON_BY_DEFAULT
		let merged: FilterList = EMPTY_LIST
		/** What the engines are given of the lists, made once for each change of them, not of a pause. */
		let made: Omit<ContentRules, "paused"> = {
			blocked: [],
			allowed: [],
			exceptions: [],
			pageScript: "",
			isolatedScript: "",
		}
		const remerge = () => {
			merged = mergeLists([bundled, ...settings.lists.flatMap((id) => copies.get(id) ?? [])])
			const scripts = blockingScripts(merged)
			made = {
				network: {
					bundled: bundledHosts,
					filters: merged.network,
					documents: [...merged.pageExceptions]
						.filter(([, kinds]) => kinds.has("Document"))
						.map(([site]) => site),
				},
				blocked: [...merged.blocked],
				allowed: [...merged.allowed],
				exceptions: merged.exceptions,
				pageScript: scripts.page,
				isolatedScript: scripts.isolated,
			}
		}
		remerge()
		const OFF: ContentRules = {
			blocked: [],
			allowed: [],
			exceptions: [],
			paused: {},
			pageScript: "",
			isolatedScript: "",
		}

		const pausedIn = (profile: BlockingProfile) =>
			(profile.private ? privatePaused.get(profile.id) : settings.paused[profile.id]) ?? []

		/** The rules the engines are given now: none while blocking is off. */
		const rules = (): ContentRules =>
			enabled()
				? {
						...made,
						paused: { ...settings.paused, ...Object.fromEntries(privatePaused) },
						...(reading && { provisional: true }),
					}
				: OFF

		const apply = () => {
			engine.setContentRules?.(rules())
			PubSub.publishUnsafe(changed, undefined)
		}
		const keep = (next: Settings) => {
			settings = next
			return storage.write(settingsFile, savedContentBlocking.write(next))
		}
		/** The pages and the person see a change at once; the file keeps it after. */
		const change = (next: Settings) =>
			Effect.suspend(() => {
				settings = next
				apply()
				return keep(next)
			})

		/** One download at a time: each reads and writes the settings as the last one left them. */
		const downloading = yield* Semaphore.make(1)
		/** Downloads the lists, each keeping its copy before when it cannot be downloaded. */
		const download = (ids: ReadonlyArray<string>) =>
			Effect.gen(function* () {
				if (ids.length === 0) return
				updating = true
				PubSub.publishUnsafe(changed, undefined)
				yield* storage.makeDirectory(join(folder, "lists"))
				for (const id of ids) {
					const subscription = BLOCKING_SUBSCRIPTIONS.find((each) => each.id === id)
					// Turned off while it waited for the one before.
					if (subscription === undefined || !settings.lists.includes(id)) continue
					const text = yield* lists.fetch(subscription.url)
					// A list turned off while it downloaded is not kept.
					if (!settings.lists.includes(id)) continue
					const failed = new Set(settings.failed ?? [])
					const list = Option.map(text, parseFilterList)
					// What does not read as a list (an error page, nothing) keeps the copy before it.
					if (Option.isNone(text) || Option.isNone(list) || !readsAsList(text.value, list.value)) {
						failed.add(id)
						yield* keep({ ...settings, failed: [...failed] })
						continue
					}
					yield* storage.write(listFile(id), text.value)
					// Or turned off while it was written: its file goes, as `setList` removed it before.
					if (!settings.lists.includes(id)) {
						yield* storage.remove(listFile(id))
						continue
					}
					copies.set(id, list.value)
					failed.delete(id)
					const now = yield* Clock.currentTimeMillis
					yield* keep({
						...settings,
						fetched: { ...settings.fetched, [id]: now },
						failed: [...failed],
					})
				}
				remerge()
			}).pipe(
				Effect.ensuring(
					Effect.sync(() => {
						updating = false
						apply()
					}),
				),
				downloading.withPermits(1),
			)

		/** The lists due now, while blocking is on: none are downloaded while it is off. */
		const due = (when: "Launch" | "Running") =>
			Effect.flatMap(Clock.currentTimeMillis, (now) =>
				enabled()
					? download(
							dueSubscriptions(
								settings.lists,
								// A list whose file is gone is due, however recently it was fetched.
								new Map(Object.entries(settings.fetched).filter(([id]) => copies.has(id))),
								now,
								when,
							),
						)
					: Effect.void,
			)

		/** The downloaded lists' copies, read one at a time after launch, and given to the pages once read. */
		const readCopies = Effect.gen(function* () {
			for (const id of settings.lists) {
				yield* Effect.yieldNow
				const text = yield* storage.read(listFile(id))
				if (text !== undefined && settings.lists.includes(id)) copies.set(id, parseFilterList(text))
			}
			const was = reading
			reading = false
			if (copies.size === 0 && !was) return
			remerge()
			apply()
		})

		// The bundled list from the start, provisionally while there are copies to read; the downloaded ones
		// once read, a moment after launch, as each takes a tenth of a second or two to parse; then the
		// lists that are due ten seconds after launch, and every few hours after that.
		apply()
		yield* Effect.forkScoped(
			readCopies.pipe(
				Effect.delay("1 second"),
				Effect.andThen(due("Launch").pipe(Effect.delay("10 seconds"))),
				Effect.andThen(Effect.forever(due("Running").pipe(Effect.delay(CHECK_EVERY)))),
			),
		)

		return {
			/** What Settings ▸ Privacy shows. */
			state: (): ContentBlockingState => ({
				enabled: enabled(),
				rules: enabled() ? ruleCount(merged) : 0,
				updating,
				subscriptions: BLOCKING_SUBSCRIPTIONS.map(({ id, name }) => {
					const copy = copies.get(id)
					return {
						id,
						name,
						enabled: settings.lists.includes(id),
						rules: copy === undefined ? null : ruleCount(copy),
						updatedAt: settings.fetched[id] ?? null,
						failed: settings.failed?.includes(id) ?? false,
					}
				}),
			}),
			/** Whether blocking is on, and not paused on the page's site. */
			isOn: enabled,
			/** Whether the profile paused blocking on the page's site, or a site it is under. */
			isPaused: (profile: BlockingProfile, url: string) => {
				const host = blockingHostOf(url)
				return host !== null && listedIn(new Set(pausedIn(profile)), host) !== undefined
			},
			/** Something of the above changed. */
			changes: Stream.fromPubSub(changed),
			setEnabled: (on: boolean) =>
				Effect.suspend(() => (on === enabled() ? Effect.void : change({ ...settings, enabled: on }))),
			/**
			 * Pauses blocking in the profile on the page's site, with its subdomains, or resumes it there. A
			 * Private profile's pause is not written.
			 */
			/** A Private profile closed: its pauses go with it. */
			forgetPrivate: (id: string) => {
				if (privatePaused.delete(id)) apply()
			},
			togglePaused: (profile: BlockingProfile, url: string) =>
				Effect.suspend(() => {
					const host = blockingHostOf(url)
					if (host === null) return Effect.void
					const paused = pausedIn(profile)
					const on = listedIn(new Set(paused), host)
					const next =
						on === undefined
							? [...paused, siteOf(url) ?? host]
							: paused.filter((each) => each !== on)
					if (!profile.private)
						return change({ ...settings, paused: { ...settings.paused, [profile.id]: next } })
					privatePaused.set(profile.id, next)
					apply()
					return Effect.void
				}),
			/** Turns an optional list on, which downloads it, or off, which forgets its copy. */
			setList: (id: string, on: boolean) =>
				Effect.gen(function* () {
					if (!BLOCKING_SUBSCRIPTIONS.some((each) => each.id === id)) return
					if (on === settings.lists.includes(id)) return
					if (on) {
						// Settings shows the list on at once, while another list may still be downloading.
						yield* change({ ...settings, lists: [...settings.lists, id] })
						yield* download([id])
						return
					}
					const { [id]: _forgotten, ...fetched } = settings.fetched
					// Its rules go from the pages, and Settings shows it off, at once: neither waits for the disk.
					copies.delete(id)
					settings = {
						...settings,
						lists: settings.lists.filter((each) => each !== id),
						fetched,
						failed: (settings.failed ?? []).filter((each) => each !== id),
					}
					remerge()
					apply()
					yield* keep(settings)
					// Turned on again meanwhile: the file is the new download's.
					if (!settings.lists.includes(id)) yield* storage.remove(listFile(id))
				}),
			/** Downloads every list that is on again. */
			update: Effect.suspend(() => download(settings.lists)),
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
