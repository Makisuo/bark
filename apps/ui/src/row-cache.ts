/**
 * The sidebar's rows, kept from one render to the next. Effect UI leaves a view node alone when the
 * render hands it the same node as last time, so a row whose tab and surroundings did not change costs
 * nothing: not building its builders again, nor comparing them with the DOM. With a thousand tabs that
 * is nearly all of them on every state the shell sends.
 */
import type { Tab } from "@bark/protocol"

/** Whether two tabs draw alike: each state brings new objects, so they are compared field by field. */
export const sameTab = (a: Tab, b: Tab) =>
	a === b ||
	(a.id === b.id &&
		a.url === b.url &&
		a.title === b.title &&
		a.name === b.name &&
		a.zone === b.zone &&
		a.folder === b.folder &&
		a.favicon === b.favicon &&
		a.tint === b.tint &&
		a.loading === b.loading &&
		a.canGoBack === b.canGoBack &&
		a.canGoForward === b.canGoForward &&
		a.audible === b.audible &&
		a.muted === b.muted &&
		a.asleep === b.asleep &&
		a.away === b.away &&
		a.pin?.url === b.pin?.url &&
		a.pin?.title === b.pin?.title &&
		a.pin?.favicon === b.pin?.favicon)

interface Kept<V> {
	readonly tab: Tab
	readonly deps: ReadonlyArray<unknown>
	readonly view: V
}

/** Past this many rows kept, the cache starts over rather than holding on to tabs long closed. */
const KEPT = 8192

/**
 * A cache of one kind of row, by key: `row` gives the view drawn last time for the key while its tab
 * draws alike and its `deps` are the same values, else it draws it again with `draw`.
 */
export const makeRowCache = <V>() => {
	const kept = new Map<string, Kept<V>>()
	return (key: string, tab: Tab, deps: ReadonlyArray<unknown>, draw: () => V): V => {
		const last = kept.get(key)
		if (
			last !== undefined &&
			sameTab(last.tab, tab) &&
			last.deps.length === deps.length &&
			last.deps.every((dep, index) => dep === deps[index])
		)
			return last.view
		if (kept.size >= KEPT) kept.clear()
		const view = draw()
		kept.set(key, { tab, deps, view })
		return view
	}
}
