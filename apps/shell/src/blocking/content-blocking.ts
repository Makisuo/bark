/**
 * Bark's own ad and tracker blocking (`docs/content-blocking.md`): whether it is on, the sites paused, the
 * optional lists and their downloaded copies, kept for every profile in `content-blocking.json` in the
 * browser's folder, and the rules made of them, which every engine's pages are given (`Engine.setContentRules`)
 * as it starts and again whenever any of it changes.
 */
import { type ContentRules, Engine } from "@bark/engine"
import { Desktop } from "@bark/engine/desktop"
import type { ContentBlocking as ContentBlockingState } from "@bark/protocol"
import { Clock, Context, Effect, Layer, Option, PubSub, Schema, Semaphore, Stream } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { join } from "node:path"
import { wholly } from "../recovery.ts"
import { Storage } from "../storage.ts"
import { BUNDLED_DOMAINS } from "./bundled-list.ts"
import { EMPTY_LIST, type FilterList, mergeLists, parseFilterList, ruleCount } from "./filters.ts"
import { blockingScript } from "./page-script.ts"
import { BLOCKING_SUBSCRIPTIONS, CHECK_EVERY, dueSubscriptions } from "./subscriptions.ts"

/**
 * Whether blocking is on for an install that never chose: on, with the bundled domain list alone, which
 * rarely gets in a page's way. Flip this to make it start off.
 */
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
		/** Hosts whose pages are not blocked. */
		paused: Schema.Array(Schema.String),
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
const NO_SETTINGS: Settings = { paused: [], lists: [], fetched: {} }

/** `content-blocking.json`, in the browser's folder: one for every profile, so a pause holds in each. */
const savedContentBlocking = {
	name: "content-blocking.json",
	read: (text: string | undefined): Settings => Option.getOrElse(decodeSettings(text), () => NO_SETTINGS),
	readable: wholly(decodeSettings),
	write: encodeSettings,
}

/** Downloads a list's text; the service's seam for tests, which download nothing. */
export class BlockingLists extends Context.Service<BlockingLists>()("bark/BlockingLists", {
	make: Effect.gen(function* () {
		const http = (yield* HttpClient.HttpClient).pipe(
			HttpClient.filterStatusOk,
			HttpClient.retryTransient({ times: 2 }),
		)
		return {
			fetch: (url: string) =>
				http.get(url).pipe(
					Effect.flatMap((response) => response.text),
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
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(FetchHttpClient.layer))
	/** Lists that never download, for a host under test. */
	static readonly offline = Layer.succeed(this, { fetch: () => Effect.succeedNone })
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
			? mergeLists([domains, parseFilterList(`${TRIAL_TRACKER}\n${TRIAL_RULES}`)])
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
		/** Each optional list's copy, read, by id. */
		const copies = new Map<string, FilterList>()
		for (const id of settings.lists) {
			const text = yield* storage.read(listFile(id))
			if (text !== undefined) copies.set(id, parseFilterList(text))
		}
		let updating = false
		const changed = yield* PubSub.unbounded<void>()

		const enabled = () => settings.enabled ?? BLOCKING_ON_BY_DEFAULT
		let merged: FilterList = EMPTY_LIST
		const remerge = () => {
			merged = mergeLists([bundled, ...settings.lists.flatMap((id) => copies.get(id) ?? [])])
		}
		remerge()

		/** The rules the engines are given now: none while blocking is off. */
		const rules = (): ContentRules =>
			enabled()
				? {
						blocked: [...merged.blocked],
						allowed: [...merged.allowed],
						paused: settings.paused,
						script: blockingScript(merged, settings.paused),
					}
				: { blocked: [], allowed: [], paused: [], script: "" }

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
					if (Option.isNone(text)) {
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
					copies.set(id, parseFilterList(text.value))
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

		// What every page runs from the start, then the lists that are due ten seconds after launch, and
		// every few hours after that.
		apply()
		yield* Effect.forkScoped(
			due("Launch").pipe(
				Effect.delay("10 seconds"),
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
			isPaused: (host: string) => settings.paused.includes(host),
			/** Something of the above changed. */
			changes: Stream.fromPubSub(changed),
			setEnabled: (on: boolean) =>
				Effect.suspend(() => (on === enabled() ? Effect.void : change({ ...settings, enabled: on }))),
			/** Pauses blocking on the host, or resumes it. */
			togglePaused: (host: string) =>
				Effect.suspend(() =>
					change({
						...settings,
						paused: settings.paused.includes(host)
							? settings.paused.filter((each) => each !== host)
							: [...settings.paused, host],
					}),
				),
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
					yield* keep({
						...settings,
						lists: settings.lists.filter((each) => each !== id),
						fetched,
						failed: (settings.failed ?? []).filter((each) => each !== id),
					})
					copies.delete(id)
					yield* storage.remove(listFile(id))
					remerge()
					apply()
				}),
			/** Downloads every list that is on again. */
			update: Effect.suspend(() => download(settings.lists)),
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
