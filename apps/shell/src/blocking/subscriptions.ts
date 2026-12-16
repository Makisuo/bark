/**
 * The optional lists Settings ▸ Privacy offers, which Bark downloads rather than bundles (their licences are
 * in `NOTICE.md`), and when each is downloaded again. Pure, with the time given, so the schedule is tested
 * without a clock: as Cra does, a launch fetches every list that is on and missing or a day old, and while
 * Bark runs it looks every six hours for one missing or a week old. A failed download keeps the copy before it.
 */

export interface Subscription {
	readonly id: string
	readonly name: string
	readonly url: string
}

export const BLOCKING_SUBSCRIPTIONS: ReadonlyArray<Subscription> = [
	{ id: "easylist", name: "EasyList", url: "https://easylist.to/easylist/easylist.txt" },
	{ id: "easyprivacy", name: "EasyPrivacy", url: "https://easylist.to/easylist/easyprivacy.txt" },
	{
		id: "ublock-filters",
		name: "uBlock filters",
		url: "https://ublockorigin.github.io/uAssets/filters/filters.txt",
	},
	{
		id: "ublock-quick-fixes",
		name: "uBlock filters – Quick fixes",
		url: "https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt",
	},
]

const HOUR = 60 * 60 * 1000
/** How old a copy may be at launch before it is downloaded again. */
export const STALE_AT_LAUNCH = 24 * HOUR
/** How old a copy may be while Bark runs before it is downloaded again. */
export const STALE_WHILE_RUNNING = 7 * 24 * HOUR
/** How often a running Bark looks for a stale copy. */
export const CHECK_EVERY = 6 * HOUR

/**
 * The lists that are on and are to be downloaded `now`: missing, or older than a launch or a running Bark
 * lets them be. `fetched` is when each list's copy was downloaded.
 */
export const dueSubscriptions = (
	enabled: ReadonlyArray<string>,
	fetched: ReadonlyMap<string, number>,
	now: number,
	when: "Launch" | "Running",
): ReadonlyArray<string> => {
	const stale = when === "Launch" ? STALE_AT_LAUNCH : STALE_WHILE_RUNNING
	return enabled.filter((id) => {
		if (!BLOCKING_SUBSCRIPTIONS.some((each) => each.id === id)) return false
		const at = fetched.get(id)
		return at === undefined || now - at >= stale || at > now
	})
}
