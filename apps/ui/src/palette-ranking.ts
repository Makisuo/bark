/**
 * How the palette weighs a row beyond how well its text matches, after Arc's command bar (ported from
 * Cra's `CommandBarRanking`, `TabSearchScope` and `ActionSearchScope`): a page visited lately rises. Times are passed in, so it is tested with any clock. Pure.
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Visits older than this lift a row no more. */
const WEEK = 7 * DAY

/** What a visit `age` milliseconds ago adds to a row's score; `null` for never. */
export const recencyBoost = (age: number | null): number => {
	if (age === null) return 0
	if (age < 10 * MINUTE) return 30
	if (age < HOUR) return 22
	if (age < DAY) return 14
	if (age < WEEK) return 7
	return 0
}

/** A row of the Tabs scope: how well the text matches it, and when it was last on screen. */
export interface TabCandidate<A> {
	readonly item: A
	/** How well the typed text matches its title or address; `null` for not at all. */
	readonly score: number | null
	/** When it was last on screen, or `null` for a tab not seen since launch. */
	readonly lastShown: number | null
}

/**
 * The Tabs scope's rows, best first. With nothing typed, every tab, the one seen last first and those not
 * seen since launch after them, in the sidebar's order. Typed, the tabs that match, the best match first
 * and the one seen more lately of two equal ones.
 */
export const rankTabScope = <A>(tabs: ReadonlyArray<TabCandidate<A>>, typed: boolean): Array<A> =>
	tabs
		.map((tab, order) => ({ tab, order }))
		.filter(({ tab }) => !typed || tab.score !== null)
		.toSorted((a, b) => {
			if (typed && a.tab.score !== b.tab.score) return (b.tab.score ?? 0) - (a.tab.score ?? 0)
			const x = a.tab.lastShown
			const y = b.tab.lastShown
			if (x !== null && y !== null && x !== y) return y - x
			if (x !== null && y === null) return -1
			if (x === null && y !== null) return 1
			return a.order - b.order
		})
		.map(({ tab }) => tab.item)

/** A row of the Actions scope: how well the text names it, and how often it was run from the palette. */
export interface ActionCandidate<A> {
	readonly item: A
	readonly score: number | null
	readonly uses: number
}

/**
 * The Actions scope's rows, best first. With nothing typed, every action, the most used first and the
 * rest in the order given. Typed, the actions the text names, the best first, use nudging it, capped so a
 * habit cannot bury a name typed out.
 */
export const rankActionScope = <A>(actions: ReadonlyArray<ActionCandidate<A>>, typed: boolean): Array<A> => {
	const value = (action: ActionCandidate<A>) =>
		typed ? (action.score ?? 0) + Math.min(action.uses, 10) * 2 : action.uses
	return actions
		.map((action, order) => ({ action, order }))
		.filter(({ action }) => !typed || action.score !== null)
		.toSorted((a, b) => value(b.action) - value(a.action) || a.order - b.order)
		.map(({ action }) => action.item)
}
