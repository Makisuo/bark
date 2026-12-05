/**
 * How much of a saved file this build can read, which decides what `Storage.load` does with it. A file
 * read whole is used as it is. One only some of whose entries can be read (written by a later Bark, say)
 * is used for those, and the file as it was is kept beside it, so the next write does not lose the rest.
 * One that cannot be read at all is kept beside it too, and the version before it (`<name>.bak`, which
 * every write keeps) is used instead when that one can be read. Pure, so it is tested without Electron.
 */
import { Option, Schema } from "effect"

export type Readable = "Whole" | "Partial" | "Unreadable"

/** For a file decoded as one: it reads whole, or not at all. */
export const wholly =
	(decode: (text: string) => Option.Option<unknown>) =>
	(text: string): Readable =>
		Option.isSome(decode(text)) ? "Whole" : "Unreadable"

/**
 * For a file that is a list read entry by entry: unreadable when it is not a list, whole when every entry
 * reads, and partial when some do not.
 */
export const entryWise =
	(entries: (text: string) => Option.Option<ReadonlyArray<unknown>>, reads: (entry: unknown) => boolean) =>
	(text: string): Readable =>
		Option.match(entries(text), {
			onNone: (): Readable => "Unreadable",
			onSome: (all) => (all.every(reads) ? "Whole" : "Partial"),
		})

/** BOUNDARY: any JSON list, its entries left to be decoded one by one. */
const decodeList = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.Unknown)))

/**
 * A file that is a JSON list, read entry by entry with `decodeEntry`: an entry this build cannot read (one
 * a later Bark wrote, say) costs that entry, not the list. A missing or unreadable file is no entries.
 */
export const listOf = <A>(decodeEntry: (entry: unknown) => Option.Option<A>) => ({
	read: (text: string | undefined): Array<A> =>
		Option.getOrElse(decodeList(text), () => []).flatMap((each) => Option.toArray(decodeEntry(each))),
	readable: entryWise(decodeList, (each) => Option.isSome(decodeEntry(each))),
})

/** The version of `file` before its last write, which a write keeps. */
export const backupOf = (file: string) => `${file}.bak`

/**
 * Where a file that could not be read (all of it, or some of its entries) is kept: beside it, with when.
 * The time has no colons, which Windows does not allow in a name.
 */
export const setAsideOf = (file: string, now: number) =>
	`${file}.corrupt-${new Date(now).toISOString().replaceAll(":", "-")}`

/** Whether `name` is a copy of the file `base` set aside by `setAsideOf`. */
export const isSetAside = (base: string, name: string) => name.startsWith(`${base}.corrupt-`)
