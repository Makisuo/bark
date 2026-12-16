/**
 * Each profile's Archive (`@bark/protocol`'s `archive.ts`): the Today tabs it archived after they went
 * unseen, and those Clear Today swept away, kept in `archive.json` in the profile with how long a tab may
 * go unseen there, and how long its Little Arcs may be left alone. It is a store of its own, apart from
 * the sidebar's tabs and the browser's history: the browser hands it tabs and asks for them back.
 *
 * The rules (what may be archived, what the file holds, how it is capped) are pure, so they are tested
 * without Electron; `ArchiveStore` keeps each profile's Archive in memory and writes it through `Storage`.
 */
import {
	type Archive,
	ArchiveAfter,
	archiveAfterMs,
	ArchivedTab,
	ArchivedTabId,
	type ArchiveReason,
	DEFAULT_ARCHIVE_AFTER,
	DEFAULT_LITTLE_ARC_ARCHIVE_AFTER,
	LittleArcArchiveAfter,
	type ProfileId,
	type TabZone,
} from "@bark/protocol"
import { Clock, Context, Effect, Layer, Option, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { type Readable } from "./recovery.ts"
import { Storage } from "./storage.ts"

/** How many tabs a profile's Archive keeps; past it the oldest go. */
export const ARCHIVE_LIMIT = 500

/** How often the Today tabs are checked for any that have gone unseen long enough to archive. */
export const ARCHIVE_CHECK_MS = 60 * 1000

/** What decides whether a tab is archived. */
export interface Archivability {
	readonly zone: TabZone
	/** Whether it is a profile's active tab: the one on screen, or the one a profile shows when swiped to. */
	readonly current: boolean
	/** Whether its page is in use, including media, edits, developer tools or agent control. */
	readonly busy: boolean
	/** When it was last on screen, or opened when it never was, in ms since the epoch. */
	readonly lastShown: number
}

/** Whether the tab has gone unseen for `after`: only an idle Today tab can be archived. */
export const archivable = (
	{ zone, current, busy, lastShown }: Archivability,
	after: ArchiveAfter,
	now: number,
) => zone === "Today" && !current && !busy && now - lastShown >= archiveAfterMs(after)

/** A tab as the browser hands it over. */
export interface ArchivingTab {
	readonly url: string
	readonly title: string
	readonly favicon: string | null
}

/** A blank page has nothing to come back to, so it is let go rather than kept. */
export const worthKeeping = ({ url }: ArchivingTab) => url !== "" && url !== "about:blank"

/**
 * The Archive with `added` at its top, newest first. A URL that is there already moves up instead of
 * being kept twice, and past `ARCHIVE_LIMIT` the oldest go.
 */
export const withArchived = (
	tabs: ReadonlyArray<ArchivedTab>,
	added: ReadonlyArray<ArchivedTab>,
): Array<ArchivedTab> => {
	const urls = new Set(added.map(({ url }) => url))
	const fresh = added.filter((tab, index) => added.findIndex(({ url }) => url === tab.url) === index)
	return [...fresh, ...tabs.filter(({ url }) => !urls.has(url))].slice(0, ARCHIVE_LIMIT)
}

/**
 * Which of the tabs archived elsewhere (another browser's) an Archive of `tabs` takes: the newest of each
 * address it does not have, newest first, only as many as it has room for. It never lets one of its own
 * go for them.
 */
export const importable = <T extends { readonly url: string; readonly archivedAt: number }>(
	tabs: ReadonlyArray<{ readonly url: string }>,
	imported: ReadonlyArray<T>,
): Array<T> => {
	const seen = new Set(tabs.map(({ url }) => url))
	return imported
		.toSorted((a, b) => b.archivedAt - a.archivedAt)
		.filter(({ url }) => !seen.has(url) && (seen.add(url), true))
		.slice(0, Math.max(0, ARCHIVE_LIMIT - tabs.length))
}

/** The Archive with what it takes of tabs archived elsewhere (`importable`) among its own, newest first. */
export const withImported = (
	tabs: ReadonlyArray<ArchivedTab>,
	imported: ReadonlyArray<ArchivedTab>,
): Array<ArchivedTab> =>
	[...tabs, ...importable(tabs, imported)].toSorted((a, b) => b.archivedAt - a.archivedAt)

/** A page with no icon of its own can report the empty `data:,`, which would draw as a broken image. */
export const iconWorthKeeping = (favicon: string | null) =>
	favicon === null || favicon === "data:," ? null : favicon

const SavedArchive = Schema.Struct({
	after: ArchiveAfter,
	littleAfter: LittleArcArchiveAfter,
	tabs: Schema.Array(ArchivedTab),
})
const ArchiveJson = Schema.fromJsonString(SavedArchive)
/**
 * The file read entry by entry: one this build cannot read (written by a later one, say) is dropped
 * rather than taking the rest of the Archive with it, and a setting it cannot read is the default.
 */
const LooseArchiveJson = Schema.fromJsonString(
	Schema.Struct({
		after: Schema.optionalKey(Schema.Unknown),
		littleAfter: Schema.optionalKey(Schema.Unknown),
		tabs: Schema.Array(Schema.Unknown),
	}),
)
const decodeLooseArchive = Schema.decodeUnknownOption(LooseArchiveJson)
const decodeAfter = Schema.decodeUnknownOption(ArchiveAfter)
const decodeLittleAfter = Schema.decodeUnknownOption(LittleArcArchiveAfter)
const decodeTab = Schema.decodeUnknownOption(ArchivedTab)

const NO_ARCHIVE: Archive = {
	after: DEFAULT_ARCHIVE_AFTER,
	littleAfter: DEFAULT_LITTLE_ARC_ARCHIVE_AFTER,
	tabs: [],
}

/** A profile's `archive.json`: a missing file, or one that is not what this writes, reads as empty. */
export const savedArchive = {
	name: "archive.json",
	read: (text: string | undefined): Archive =>
		Option.match(decodeLooseArchive(text), {
			onNone: () => NO_ARCHIVE,
			onSome: ({ after, littleAfter, tabs }) => ({
				after: Option.getOrElse(decodeAfter(after), () => DEFAULT_ARCHIVE_AFTER),
				littleAfter: Option.getOrElse(
					decodeLittleAfter(littleAfter),
					() => DEFAULT_LITTLE_ARC_ARCHIVE_AFTER,
				),
				tabs: tabs.flatMap((tab) => Option.toArray(decodeTab(tab))).slice(0, ARCHIVE_LIMIT),
			}),
		}),
	readable: (text: string): Readable =>
		Option.match(decodeLooseArchive(text), {
			onNone: (): Readable => "Unreadable",
			onSome: ({ after, littleAfter, tabs }) =>
				(after === undefined || Option.isSome(decodeAfter(after))) &&
				(littleAfter === undefined || Option.isSome(decodeLittleAfter(littleAfter))) &&
				tabs.every((tab) => Option.isSome(decodeTab(tab)))
					? "Whole"
					: "Partial",
		}),
	write: Schema.encodeSync(ArchiveJson),
}

interface Kept {
	readonly file: string
	archive: Archive
}

export class ArchiveStore extends Context.Service<ArchiveStore>()("bark/ArchiveStore", {
	make: Effect.gen(function* () {
		const storage = yield* Storage
		const archives = new Map<ProfileId, Kept>()

		const save = (kept: Kept) =>
			storage.save(kept.file, savedArchive.write(kept.archive)).pipe(Effect.asVoid)

		/** Changes the profile's Archive and writes it; a profile that was never opened has none to change. */
		const change = (profile: ProfileId, next: (archive: Archive) => Archive) =>
			Effect.suspend(() => {
				const kept = archives.get(profile)
				if (kept === undefined) return Effect.void
				kept.archive = next(kept.archive)
				return save(kept)
			})

		return {
			/** Reads the profile's Archive from its directory, before anything is archived there. */
			open: Effect.fn("ArchiveStore.open")(function* (profile: ProfileId, dir: string) {
				const file = join(dir, savedArchive.name)
				archives.set(profile, {
					file,
					archive: savedArchive.read(yield* storage.load(file, savedArchive.readable)),
				})
			}),
			/** The profile's Archive as it is now. */
			of: (profile: ProfileId): Archive => archives.get(profile)?.archive ?? NO_ARCHIVE,
			/** Puts the tabs at the top of the profile's Archive; blank pages are not kept. */
			add: Effect.fn("ArchiveStore.add")(function* (
				profile: ProfileId,
				tabs: ReadonlyArray<ArchivingTab>,
				reason: ArchiveReason,
			) {
				const kept = tabs.filter(worthKeeping)
				if (kept.length === 0) return
				const archivedAt = yield* Clock.currentTimeMillis
				const added = kept.map((tab): ArchivedTab => ({
					...tab,
					favicon: iconWorthKeeping(tab.favicon),
					id: ArchivedTabId.make(randomUUID()),
					archivedAt,
					reason,
				}))
				yield* change(profile, (archive) => ({
					...archive,
					tabs: withArchived(archive.tabs, added),
				}))
			}),
			/**
			 * Puts tabs archived in another browser among the profile's, by when each was archived, and says
			 * how many of them it kept: none at an address it has, nor past the room it has left.
			 */
			bring: (
				profile: ProfileId,
				tabs: ReadonlyArray<
					ArchivingTab & { readonly archivedAt: number; readonly reason: ArchiveReason }
				>,
			) =>
				Effect.suspend(() => {
					const imported = tabs.filter(worthKeeping).map((tab): ArchivedTab => ({
						...tab,
						favicon: iconWorthKeeping(tab.favicon),
						id: ArchivedTabId.make(randomUUID()),
					}))
					if (imported.length === 0 || !archives.has(profile)) return Effect.succeed(0)
					const ids = new Set(imported.map(({ id }) => id))
					let kept = 0
					return change(profile, (archive) => {
						const next = withImported(archive.tabs, imported)
						kept = next.filter(({ id }) => ids.has(id)).length
						return { ...archive, tabs: next }
					}).pipe(Effect.map(() => kept))
				}),
			/** Takes the tab out of the Archive to be restored, if it is there. */
			take: (profile: ProfileId, id: ArchivedTabId) =>
				Effect.suspend(() => {
					const tab = archives.get(profile)?.archive.tabs.find((each) => each.id === id)
					if (tab === undefined) return Effect.succeedNone
					return change(profile, (archive) => ({
						...archive,
						tabs: archive.tabs.filter((each) => each.id !== id),
					})).pipe(Effect.as(Option.some(tab)))
				}),
			forget: (profile: ProfileId, id: ArchivedTabId) =>
				change(profile, (archive) => ({
					...archive,
					tabs: archive.tabs.filter((each) => each.id !== id),
				})),
			setAfter: (profile: ProfileId, after: ArchiveAfter) =>
				change(profile, (archive) => ({ ...archive, after })),
			setLittleAfter: (profile: ProfileId, littleAfter: LittleArcArchiveAfter) =>
				change(profile, (archive) => ({ ...archive, littleAfter })),
			/** Lets go of a deleted profile's Archive; its file goes with the profile's directory. */
			close: (profile: ProfileId) => void archives.delete(profile),
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
