/**
 * What the command palette learns of a profile as it is used, as Arc's command bar keeps it
 * (`StorableCommandBarAdditionalRanking.json`, Cra's `RankingData`): the page picked for each typed text,
 * which then ranks first for it; the tabs switched to lately; and how often each action was run from the
 * palette. Saved per profile in `palette.json`; the Private profile learns nothing. It is sent to the
 * palette's view alone (`Channel.paletteMemory`), never in UI state, which agents read too. Pure.
 */
import { Schema } from "effect"

export const PaletteMemory = Schema.Struct({
	/**
	 * Each typed text (`pickKey`) with the address last picked for it, the least lately picked first. A
	 * list, not a record, whose keys would put a number typed (`42`) first whenever it was picked.
	 */
	picks: Schema.Array(Schema.Struct({ text: Schema.String, url: Schema.String })),
	/** A tab's id → when it was switched to, oldest first, the last `SWITCHES_KEPT`. */
	switches: Schema.Record(Schema.String, Schema.Array(Schema.Finite)),
	/** An action's id → how many times it was run from the palette. */
	actions: Schema.Record(Schema.String, Schema.Int),
})
export type PaletteMemory = typeof PaletteMemory.Type

export const EMPTY_PALETTE_MEMORY: PaletteMemory = { picks: [], switches: {}, actions: {} }

/**
 * What a pick in the palette teaches it, which it sends the shell: the page picked for the typed text, or
 * an action run from it.
 */
export const PalettePick = Schema.TaggedUnion({
	Page: { url: Schema.String },
	Action: { id: Schema.String },
})
export type PalettePick = typeof PalettePick.Type

/** What a learned pick adds to its page's score for the text it was picked for, as in Arc. */
export const LEARNED_PICK_BOOST = 150

/** How many texts the palette remembers a pick for, as Cra; past it the oldest goes. */
export const PICKS_KEPT = 500

/** How many switches to a tab are kept. */
const SWITCHES_KEPT = 10

const WEEK = 7 * 24 * 60 * 60 * 1000

/** A typed text as picks are kept by: lowercased, without spaces at either end. */
const pickKey = (typed: string): string => typed.trim().toLowerCase()

/**
 * The memory with `url` picked for `typed`, which moves to the newest, picked again or not; nothing typed learns nothing.
 * Past `PICKS_KEPT` texts, the oldest is forgotten.
 */
export const learnPick = (memory: PaletteMemory, typed: string, url: string): PaletteMemory => {
	const text = pickKey(typed)
	if (text === "") return memory
	const last = memory.picks.at(-1)
	if (last?.text === text && last.url === url) return memory
	const kept = memory.picks.filter((each) => each.text !== text)
	return { ...memory, picks: [...kept, { text, url }].slice(-PICKS_KEPT) }
}

/** The address learned for `typed`, if one was. */
export const learnedFor = (memory: PaletteMemory, typed: string): string | undefined => {
	const text = pickKey(typed)
	return memory.picks.find((each) => each.text === text)?.url
}

/**
 * The memory without the picks that went to any of `urls`, as deleting a page from the history, or
 * clearing it, asks.
 */
export const forgetPicksOf = (memory: PaletteMemory, urls: ReadonlySet<string>): PaletteMemory => {
	const kept = memory.picks.filter((each) => !urls.has(each.url))
	return kept.length === memory.picks.length ? memory : { ...memory, picks: kept }
}

/**
 * When the tab was switched to, its own key only: a record's inherited keys (`constructor`) are none of
 * them.
 */
export const switchesOf = (memory: PaletteMemory, tab: string): ReadonlyArray<number> =>
	Object.hasOwn(memory.switches, tab) ? (memory.switches[tab] ?? []) : []

/** The memory with the tab switched to at `at`, keeping its last `SWITCHES_KEPT` switches. */
export const noteSwitch = (memory: PaletteMemory, tab: string, at: number): PaletteMemory => ({
	...memory,
	switches: { ...memory.switches, [tab]: [...switchesOf(memory, tab), at].slice(-SWITCHES_KEPT) },
})

/** The memory without the switches of tabs that are no longer open. */
export const keepSwitchesOf = (memory: PaletteMemory, open: ReadonlySet<string>): PaletteMemory => {
	const kept = Object.entries(memory.switches).filter(([tab]) => open.has(tab))
	return kept.length === Object.keys(memory.switches).length
		? memory
		: { ...memory, switches: Object.fromEntries(kept) }
}

/** How many of a tab's switches fall in the week before `now`, at most `SWITCHES_KEPT` (Cra's `recentSwitches`). */
export const recentSwitches = (switches: ReadonlyArray<number> | undefined, now: number): number =>
	switches === undefined ? 0 : switches.filter((at) => at > now - WEEK).length

/** The memory with one more run of the action. */
export const noteActionUse = (memory: PaletteMemory, action: string): PaletteMemory => ({
	...memory,
	actions: { ...memory.actions, [action]: actionUses(memory, action) + 1 },
})

/** How often the action was run from the palette. */
export const actionUses = (memory: PaletteMemory, action: string): number =>
	Object.hasOwn(memory.actions, action) ? (memory.actions[action] ?? 0) : 0
