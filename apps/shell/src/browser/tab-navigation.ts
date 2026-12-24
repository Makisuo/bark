/** Back can cross into an opener. Keep that pending selection private until close or Stay. */
import { insertedIn, type Placed } from "@bark/browser-state/tabs"
import type { EngineName } from "@bark/engine"
import { backStep, type TabId } from "@bark/protocol"
import { Match } from "effect"
import { historyOf, live, type OpenTab, type Profile, titleOf, urlOf } from "../browser-model.ts"
import { atPin, historyGoingTo, pinIn } from "../pinned-page.ts"

interface NavigationOptions {
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	readonly openers: ReadonlyMap<TabId, TabId>
	readonly current: () => Profile
	readonly placeOf: (id: TabId) => Placed | undefined
	readonly inSplit: (id: TabId) => boolean
	readonly select: (id: TabId) => void
	readonly closeAsking: (id: TabId, reopenable: boolean) => void
	readonly engineFor: (owner: Profile, url: string) => EngineName
	readonly routes: boolean
	readonly switchPage: (open: OpenTab, url: string, engine: EngineName) => void
	readonly changed: (owner: Profile) => void
}

export const makeTabNavigation = ({
	tabs,
	openers,
	current,
	placeOf,
	inSplit,
	select,
	closeAsking,
	engineFor,
	routes,
	switchPage,
	changed,
}: NavigationOptions) => {
	const backingTo = new Map<TabId, TabId>()
	const referrerOf = (open: OpenTab): OpenTab | undefined => {
		const from = openers.get(open.id)
		const referrer = from === undefined ? undefined : tabs.get(from)
		return referrer !== undefined && referrer !== open && referrer.profile === open.profile
			? referrer
			: undefined
	}

	const goHome = (open: OpenTab) => {
		const { pin } = open
		if (pin === null || placeOf(open.id)?.zone === "Today") return
		open.url = pin.url
		open.title = pin.title
		open.favicon = pin.favicon
		open.history = null
		open.committed = null
		open.visited = null
		open.engine = engineFor(open.profile, pin.url)
		changed(open.profile)
	}

	/** Each profile's order as its pins were last settled. */
	const settled = new WeakMap<Profile, ReadonlyArray<Placed>>()
	const settlePins = (owner: Profile) => {
		const { order } = owner
		const before = settled.get(owner)
		if (before === order) return
		settled.set(owner, order)
		// A launch puts its tabs in one at a time: the others need not be gone through for each.
		const inserted = before && insertedIn(before, order)
		for (const { id, zone } of inserted ? [inserted] : order) {
			const open = tabs.get(id)
			if (open === undefined) continue
			const pin = pinIn(zone, open.pin, () => ({
				url: urlOf(open),
				title: titleOf(open),
				favicon: open.favicon,
			}))
			if (pin === open.pin) continue
			open.pin = pin
			open.homing = false
		}
	}

	const pageCanGoBack = (open: OpenTab) =>
		live(open)?.canGoBack() === true || ((open.committed ?? open.history)?.index ?? 0) > 0

	const backStepOf = (open: OpenTab, canGoBack: boolean) =>
		backStep({
			canGoBack,
			hasReferrer: referrerOf(open) !== undefined,
			today: placeOf(open.id)?.zone === "Today",
			inSplit: inSplit(open.id),
		})

	const goBackIn = (open: OpenTab, reopenable: boolean) => {
		Match.value(backStepOf(open, pageCanGoBack(open))).pipe(
			Match.when("History", () => live(open)?.goBack()),
			Match.when("Referrer", () => {
				const referrer = referrerOf(open)
				if (referrer === undefined) return
				select(referrer.id)
				backingTo.set(open.id, referrer.id)
				closeAsking(open.id, reopenable)
			}),
			Match.when("None", () => undefined),
			Match.exhaustive,
		)
	}

	const goToPinnedPage = (id: TabId) => {
		const open = tabs.get(id)
		if (open === undefined || open.pin === null || placeOf(id)?.zone === "Today") return
		const { pin } = open
		if (!atPin(pin, urlOf(open))) {
			const destination = engineFor(open.profile, pin.url)
			if (routes && open.engine !== destination) switchPage(open, pin.url, destination)
			else if (open.view === null) {
				open.history = historyGoingTo(
					historyOf(open) ?? {
						entries: [{ url: urlOf(open), title: titleOf(open) }],
						index: 0,
					},
					pin.url,
					pin.title,
				)
				open.url = pin.url
				open.title = pin.title
				open.favicon = pin.favicon
				changed(open.profile)
			} else {
				open.homing = true
				open.view.page.load(pin.url)
			}
		}
		select(id)
	}

	const finishBack = (open: OpenTab) => {
		const { id } = open
		const back = backingTo.get(id)
		backingTo.delete(id)
		const cur = current()
		if (
			back !== undefined &&
			open.profile === cur &&
			cur.activeTabId === id &&
			referrerOf(open)?.id === back
		)
			select(back)
	}
	return {
		goHome,
		settlePins,
		goBackIn,
		goToPinnedPage,
		finishBack,
		cancelBack: (id: TabId) => backingTo.delete(id),
		canGoBack: (open: OpenTab) => backStepOf(open, pageCanGoBack(open)) !== "None",
	}
}
