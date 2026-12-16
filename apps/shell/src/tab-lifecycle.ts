import type { SystemMemory } from "@bark/engine/desktop"
import { DEFAULT_MEMORY_SAVER, type MemorySaver, type PageUse, type TabId } from "@bark/protocol"
import { Match } from "effect"

const MINUTE = 60_000
const GIB = 1024 ** 3
const MIB = 1024 ** 2

/** What a page is taken to hold when the host cannot measure it, as Chrome takes it. */
const UNMEASURED = 80 * MIB

/**
 * Why a page stays awake. What the browser knows of it: an agent drives it, it is closing, loading or
 * waking, it plays or is heard, its developer tools are open, or its site may show notifications (so Slack
 * and Gmail keep notifying). And what the page itself says it is in the middle of (`PageUse`), which the
 * browser asks just before it would sleep (`Page.inUse`).
 */
export type AwakeReason =
	| "Driven"
	| "Closing"
	| "Loading"
	| "Waking"
	| "Playing"
	| "DevTools"
	| "Notifications"
	| PageUse

/** What the browser knows of a page, of which `awakeReasons` says what keeps it awake. */
export interface AwakeSignals {
	readonly driven: boolean
	readonly closing: boolean
	readonly loading: boolean
	readonly waking: boolean
	/** Its media plays, or the page is heard. */
	readonly playing: boolean
	readonly devTools: boolean
	/** A video of it is in Picture in Picture, as the host last said. */
	readonly pictured: boolean
	/** Its site is allowed to show notifications. */
	readonly notifications: boolean
}

/** Why the page stays awake, by what the browser knows of it; none when it may sleep. */
export const awakeReasons = (signals: AwakeSignals): ReadonlyArray<AwakeReason> => {
	const reasons: Array<AwakeReason> = []
	if (signals.driven) reasons.push("Driven")
	if (signals.closing) reasons.push("Closing")
	if (signals.loading) reasons.push("Loading")
	if (signals.waking) reasons.push("Waking")
	if (signals.playing) reasons.push("Playing")
	if (signals.devTools) reasons.push("DevTools")
	if (signals.pictured) reasons.push("PictureInPicture")
	if (signals.notifications) reasons.push("Notifications")
	return reasons
}

/**
 * How long a page that would not sleep is left before it is asked again, as Cra leaves it: what kept it
 * awake (a draft, a call) seldom ends within the minute between passes. Showing the tab forgets it.
 */
export const REFUSAL_BACKOFF = 10 * MINUTE

/**
 * What keeps a page awake only for so long: what the page says of itself (its own `onbeforeunload`, which
 * a site can set and never clear) and its site's notification permission. Typed text, a call, capture, a
 * device, Picture in Picture and what the browser itself sees always keep it.
 */
const SOFT_AWAKE: ReadonlySet<AwakeReason | "NoReply"> = new Set(["BeforeUnload", "Notifications"])

/** How long a page kept awake by soft reasons alone (`SOFT_AWAKE`) may go unshown before they no longer hold. */
export const SOFT_AWAKE_LIMIT = 4 * 60 * MINUTE

/**
 * The reasons that still keep a page awake: under memory pressure (`lifecyclePolicy`'s `pressed`), or once
 * the page has gone unshown, so untouched, for `SOFT_AWAKE_LIMIT`, its soft reasons (`SOFT_AWAKE`) no longer
 * do.
 */
export const holding = <R extends AwakeReason | "NoReply">(
	reasons: ReadonlyArray<R>,
	pressed: boolean,
	unshownFor: number,
): ReadonlyArray<R> =>
	pressed || unshownFor >= SOFT_AWAKE_LIMIT ? reasons.filter((reason) => !SOFT_AWAKE.has(reason)) : reasons

/** Live pages share one budget across profiles. Frozen pages still own their renderers. */
export interface LifecycleTab {
	readonly id: TabId
	readonly state: "Active" | "Background" | "Frozen" | "Sleeping"
	readonly lastShown: number
	/** Why it stays awake (`awakeReasons`): a page with any is never put to sleep, and a frozen one resumes. */
	readonly awake: ReadonlyArray<AwakeReason>
	/** When the page last said it was in use as it was about to sleep (`REFUSAL_BACKOFF`). */
	readonly refusedAt?: number
	readonly canFreeze: boolean
	/** Its share of its renderer's memory in bytes, or `undefined` when the host cannot measure it. */
	readonly memory?: number
}

/**
 * Default to a mid-sized machine if the host has no reading. Capacity sets the usual working set,
 * while low headroom shortens the grace period and raises the limit on work in one pass. Cap the
 * pressure thresholds in bytes so a large machine with several GiB available is left alone. Memory
 * pressure applies in every mode (`pressed`); the mode sets what happens without it: `Off` sleeps nothing, `Balanced`
 * keeps about 1.5 pages per GiB for an hour or two, and `Maximum` keeps half as many for half an hour.
 */
export const lifecyclePolicy = (memory?: SystemMemory, saver: MemorySaver = DEFAULT_MEMORY_SAVER) => {
	const sample = memory && Number.isFinite(memory.total) && memory.total > 0 ? memory : undefined
	const total = sample?.total ?? 8 * GIB
	const available = sample?.available
	const headroom = available !== undefined && available >= 0 ? available : Infinity
	const budget = Math.min(48, Math.max(6, Math.round((1.5 * total) / GIB)))
	if (headroom <= Math.min(GIB, total * 0.05))
		return {
			budget: Math.max(2, Math.floor(budget / 4)),
			grace: MINUTE,
			idle: 5 * MINUTE,
			limit: 6,
			pressed: true,
		}
	if (headroom <= Math.min(2 * GIB, total * 0.12))
		return {
			budget: Math.floor(budget / 2),
			grace: 2 * MINUTE,
			idle: 20 * MINUTE,
			limit: 4,
			pressed: true,
		}
	return Match.value(saver).pipe(
		Match.when("Off", () => ({
			budget: Infinity,
			grace: 5 * MINUTE,
			idle: Infinity,
			limit: 2,
			pressed: false,
		})),
		Match.when("Balanced", () => {
			const idle = total <= 4 * GIB ? 30 : total >= 16 * GIB ? 120 : 60
			return { budget, grace: 5 * MINUTE, idle: idle * MINUTE, limit: 2, pressed: false }
		}),
		Match.when("Maximum", () => ({
			budget: Math.max(4, Math.floor(budget / 2)),
			grace: 2 * MINUTE,
			idle: 30 * MINUTE,
			limit: 4,
			pressed: false,
		})),
		Match.exhaustive,
	)
}

/** How many of `values` come before `value`, by `before`: equal values share a rank. */
const rankIn = (values: ReadonlyArray<number>, value: number, before: (a: number, b: number) => boolean) =>
	values.reduce((count, other) => (before(other, value) ? count + 1 : count), 0)

/**
 * The tabs in the order they should sleep, as Firefox's tab unloader orders them: each tab's place by how
 * long ago it was shown, added to its place by how much memory it holds, so a heavy page seen a while ago
 * goes before a light one seen a little earlier. Ties go to the one shown longest ago, then input order.
 */
export const sleepOrder = (tabs: ReadonlyArray<LifecycleTab>): ReadonlyArray<LifecycleTab> => {
	const shown = tabs.map((tab) => tab.lastShown)
	const held = tabs.map((tab) => tab.memory ?? UNMEASURED)
	const score = new Map(
		tabs.map((tab, index) => [
			tab,
			rankIn(shown, tab.lastShown, (a, b) => a < b) +
				rankIn(held, held[index] ?? UNMEASURED, (a, b) => a > b),
		]),
	)
	return [...tabs].sort((a, b) => (score.get(a) ?? 0) - (score.get(b) ?? 0) || a.lastShown - b.lastShown)
}

/**
 * Sleep pages down to budget, heaviest and least recently shown first (`sleepOrder`), and those past their
 * idle deadline. A page inside the budget can freeze sooner on hosts that support it. Resuming protected
 * pages is urgent and never consumes the pass's reclamation allowance. What a page says of itself gives way
 * to memory pressure and to long disuse (`holding`). A page that refused to sleep is
 * left out until `REFUSAL_BACKOFF` has passed, and is not counted against the pass's limit.
 */
export const planTabLifecycle = (
	tabs: ReadonlyArray<LifecycleTab>,
	now: number,
	memory?: SystemMemory,
	saver: MemorySaver = DEFAULT_MEMORY_SAVER,
) => {
	const { budget, grace, idle, limit, pressed } = lifecyclePolicy(memory, saver)
	const sleep: Array<TabId> = []
	const freeze: Array<TabId> = []
	const resume: Array<TabId> = []
	const eligible: Array<LifecycleTab> = []
	let live = 0
	for (const tab of tabs) {
		if (tab.state === "Sleeping") continue
		live++
		if (tab.state === "Active") continue
		if (holding(tab.awake, pressed, now - tab.lastShown).length > 0) {
			if (tab.state === "Frozen") resume.push(tab.id)
		} else if (tab.refusedAt !== undefined && now - tab.refusedAt < REFUSAL_BACKOFF) continue
		else if (now - tab.lastShown >= grace) eligible.push(tab)
	}
	for (const tab of sleepOrder(eligible)) {
		if (sleep.length + freeze.length >= limit) break
		if (live - sleep.length > budget || now - tab.lastShown >= idle) sleep.push(tab.id)
		else if (tab.state === "Background" && tab.canFreeze) freeze.push(tab.id)
	}
	return { sleep, freeze, resume }
}

/**
 * Why the page would not sleep, by its answer to `Page.inUse`: what it is in the middle of, or `NoReply`
 * for a page that did not answer in time (it is stuck), which is not slept either, as in Cra. A page that
 * could not be asked (its renderer went, or its script failed) answers nothing, and may sleep.
 */
export const refusal = (answer: ReadonlyArray<PageUse> | undefined): ReadonlyArray<PageUse | "NoReply"> =>
	answer === undefined ? ["NoReply"] : answer
