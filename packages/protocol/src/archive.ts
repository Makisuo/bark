/**
 * The Archive, as Arc's: where a profile's Today tabs go when they are left unseen long enough
 * (`ArchiveAfter`), or are cleared with Clear Today. Each is kept as its URL, title and icon, to be found
 * again from the Archive or the command palette and restored as a Today tab.
 */
import { Match, Schema } from "effect"

export const ArchivedTabId = Schema.String.pipe(Schema.brand("ArchivedTabId"))
export type ArchivedTabId = typeof ArchivedTabId.Type

/** How long a Today tab may go unseen before it is archived, chosen per profile. Arc's default is 12 hours. */
export const ArchiveAfter = Schema.Literals(["12Hours", "24Hours", "7Days", "30Days"])
export type ArchiveAfter = typeof ArchiveAfter.Type

export const ARCHIVE_AFTER: ReadonlyArray<ArchiveAfter> = ArchiveAfter.literals
export const DEFAULT_ARCHIVE_AFTER: ArchiveAfter = "12Hours"

const HOUR_MS = 60 * 60 * 1000

export const archiveAfterMs = (after: ArchiveAfter): number =>
	Match.value(after).pipe(
		Match.when("12Hours", () => 12 * HOUR_MS),
		Match.when("24Hours", () => 24 * HOUR_MS),
		Match.when("7Days", () => 7 * 24 * HOUR_MS),
		Match.when("30Days", () => 30 * 24 * HOUR_MS),
		Match.exhaustive,
	)

export const archiveAfterLabel = (after: ArchiveAfter): string =>
	Match.value(after).pipe(
		Match.when("12Hours", () => "12 hours"),
		Match.when("24Hours", () => "24 hours"),
		Match.when("7Days", () => "7 days"),
		Match.when("30Days", () => "30 days"),
		Match.exhaustive,
	)

/** Why the tab is in the Archive: left unseen (`Archived`), or swept away with Clear Today (`Cleared`). */
export const ArchiveReason = Schema.Literals(["Archived", "Cleared"])
export type ArchiveReason = typeof ArchiveReason.Type

export const ArchivedTab = Schema.Struct({
	id: ArchivedTabId,
	url: Schema.String,
	title: Schema.String,
	/** Its icon's URL; in `BrowserState`, an inline icon is served at a `bark-icon:` URL as a tab's is. */
	favicon: Schema.NullOr(Schema.String),
	/** When it went to the Archive, in milliseconds since the epoch. */
	archivedAt: Schema.Finite,
	reason: ArchiveReason,
})
export type ArchivedTab = typeof ArchivedTab.Type

/** The active profile's Archive, as the UI sees it. */
export const Archive = Schema.Struct({
	after: ArchiveAfter,
	/**
	 * Newest first. Only sent while the Archive or the command palette is open, the two that show it, so
	 * the state the shell sends on every change stays small the rest of the time.
	 */
	tabs: Schema.Array(ArchivedTab),
})
export type Archive = typeof Archive.Type
