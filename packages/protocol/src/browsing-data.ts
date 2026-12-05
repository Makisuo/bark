/**
 * Clear Browsing Data (Settings ▸ Privacy, the History menu, the palette): what of a profile's browsing is
 * forgotten, and from when. Pure, so the shell's bookkeeping is tested without Electron.
 */
import { Match, Schema } from "effect"
import type { HistoryEntry } from "./history.ts"

/** How far back to forget, as Chrome offers it. */
export const ClearRange = Schema.Literals(["LastHour", "Today", "LastWeek", "AllTime"])
export type ClearRange = typeof ClearRange.Type

/** The ranges in the order Settings lists them. */
export const CLEAR_RANGES: ReadonlyArray<ClearRange> = ["LastHour", "Today", "LastWeek", "AllTime"]

export const clearRangeLabel = (range: ClearRange): string =>
	Match.value(range).pipe(
		Match.when("LastHour", () => "Last Hour"),
		Match.when("Today", () => "Today"),
		Match.when("LastWeek", () => "Last 7 Days"),
		Match.when("AllTime", () => "All Time"),
		Match.exhaustive,
	)

const HOUR_MS = 60 * 60 * 1000
const WEEK_MS = 7 * 24 * HOUR_MS

/** The moment `range` reaches back to from `now`, in ms since the epoch; today starts at local midnight. */
export const clearedSince = (range: ClearRange, now: number): number =>
	Match.value(range).pipe(
		Match.when("LastHour", () => now - HOUR_MS),
		Match.when("Today", () => new Date(now).setHours(0, 0, 0, 0)),
		Match.when("LastWeek", () => now - WEEK_MS),
		Match.when("AllTime", () => Number.NEGATIVE_INFINITY),
		Match.exhaustive,
	)

/**
 * What to forget. `history` is `history.json` from `range`, and with All Time the closed tabs and each
 * open tab's Back and Forward too. `cookies` (with every site's storage) and `cache` are cleared whole,
 * whatever the range: Chromium does not say when they were stored. `downloads` is the downloads list from
 * `range`; the files stay in Downloads.
 */
export const BrowsingData = Schema.Struct({
	range: ClearRange,
	history: Schema.Boolean,
	cookies: Schema.Boolean,
	cache: Schema.Boolean,
	downloads: Schema.Boolean,
})
export type BrowsingData = typeof BrowsingData.Type

/** What Settings offers first, as Chrome does: the last hour's history, cookies and cache. */
export const DEFAULT_BROWSING_DATA: BrowsingData = {
	range: "LastHour",
	history: true,
	cookies: true,
	cache: true,
	downloads: false,
}

/** The history without the pages last visited at or after `since`. */
export const forgetHistorySince = (
	history: ReadonlyArray<HistoryEntry>,
	since: number,
): ReadonlyArray<HistoryEntry> => history.filter((entry) => entry.lastVisit < since)
