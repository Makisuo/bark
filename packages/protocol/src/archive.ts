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

/**
 * How long a Little Arc may be left alone before it is closed, its page kept in the Archive, as Arc's
 * Settings ▸ Links ▸ "Archive Little Arcs after": 1, 6 (Arc's default) or 12 hours.
 */
export const LittleArcArchiveAfter = Schema.Literals(["1Hour", "6Hours", "12Hours"])
export type LittleArcArchiveAfter = typeof LittleArcArchiveAfter.Type

export const LITTLE_ARC_ARCHIVE_AFTER: ReadonlyArray<LittleArcArchiveAfter> = LittleArcArchiveAfter.literals
export const DEFAULT_LITTLE_ARC_ARCHIVE_AFTER: LittleArcArchiveAfter = "6Hours"

export const littleArcArchiveAfterMs = (after: LittleArcArchiveAfter): number =>
	Match.value(after).pipe(
		Match.when("1Hour", () => HOUR_MS),
		Match.when("6Hours", () => 6 * HOUR_MS),
		Match.when("12Hours", () => 12 * HOUR_MS),
		Match.exhaustive,
	)

export const littleArcArchiveAfterLabel = (after: LittleArcArchiveAfter): string =>
	Match.value(after).pipe(
		Match.when("1Hour", () => "1 hour"),
		Match.when("6Hours", () => "6 hours"),
		Match.when("12Hours", () => "12 hours"),
		Match.exhaustive,
	)

/**
 * Whether a Little Arc last used at `lastUsed` is archived at `now`: left alone for `after`. The one with
 * the keyboard is in use, however long it has been.
 */
export const littleArcExpired = (
	{ lastUsed, focused }: { readonly lastUsed: number; readonly focused: boolean },
	after: LittleArcArchiveAfter,
	now: number,
) => !focused && now - lastUsed >= littleArcArchiveAfterMs(after)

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
	/** How long the profile's Little Arcs may be left alone. */
	littleAfter: LittleArcArchiveAfter,
	/**
	 * Newest first. Only sent while the Archive or the command palette is open, the two that show it, so
	 * the state the shell sends on every change stays small the rest of the time.
	 */
	tabs: Schema.Array(ArchivedTab),
})
export type Archive = typeof Archive.Type
