import { TabId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import {
	type AwakeReason,
	type AwakeSignals,
	awakeReasons,
	type LifecycleTab,
	holding,
	lifecyclePolicy,
	planTabLifecycle,
	REFUSAL_BACKOFF,
	refusal,
	SOFT_AWAKE_LIMIT,
	sleepOrder,
} from "./tab-lifecycle.ts"

const minute = 60_000
const now = 300 * minute
const gib = 1024 ** 3
const small = { total: 4 * gib }
const large = { total: 32 * gib }
const tight = { total: 8 * gib, available: 0.75 * gib }
const critical = { total: 8 * gib, available: 0.25 * gib }
const tab = (id: string, minutes: number, overrides?: Partial<LifecycleTab>): LifecycleTab => ({
	id: TabId.make(id),
	state: "Background",
	lastShown: now - minutes * minute,
	awake: [],
	canFreeze: false,
	...overrides,
})

describe("tab lifecycle", () => {
	it("retains a larger working set for longer with more physical memory", () => {
		const tabs = Array.from({ length: 8 }, (_, i) => tab(String(i), 8))
		expect(planTabLifecycle(tabs, now, small).sleep).toEqual(["0", "1"])
		expect(planTabLifecycle(tabs, now, large).sleep).toEqual([])
		const idle = [tab("older", 60)]
		expect(planTabLifecycle(idle, now, small).sleep).toEqual(["older"])
		expect(planTabLifecycle(idle, now, large).sleep).toEqual([])
		expect(planTabLifecycle(idle, now).sleep).toEqual(["older"])
	})

	it("uses available memory to reduce the live budget, always leaving a grace period", () => {
		const tabs = Array.from({ length: 8 }, (_, i) => tab(String(i), 2))
		expect(planTabLifecycle(tabs, now, { total: tight.total }).sleep).toEqual([])
		expect(planTabLifecycle(tabs, now, tight).sleep).toEqual(["0", "1"])
		expect(planTabLifecycle(tabs, now, critical).sleep).toEqual(["0", "1", "2", "3", "4"])
		expect(planTabLifecycle(tabs, now - minute - 1, critical).sleep).toEqual([])
		expect(planTabLifecycle(tabs, now - minute, critical).sleep).toHaveLength(5)
	})

	it("does not mistake missing readings or several available GiB for pressure", () => {
		expect(lifecyclePolicy({ total: 0, available: 0 })).toEqual(lifecyclePolicy())
		expect(lifecyclePolicy({ ...large, available: 3 * gib })).toEqual(lifecyclePolicy(large))
		expect(lifecyclePolicy({ ...small, available: -1 })).toEqual(lifecyclePolicy(small))
		expect(lifecyclePolicy({ ...small, available: NaN })).toEqual(lifecyclePolicy(small))
	})

	it("counts protected and frozen pages, excludes sleepers and stops at budget", () => {
		const tabs = [
			tab("active", 200, { state: "Active" }),
			tab("busy", 200, { awake: ["Playing"] }),
			tab("cold", 2, { state: "Frozen" }),
			tab("warm", 1),
			tab("gone", 200, { state: "Sleeping" }),
		]
		expect(planTabLifecycle(tabs, now, critical)).toEqual({ sleep: ["cold"], freeze: [], resume: [] })
	})

	it("limits each pass in oldest-first order, breaking ties in input order", () => {
		const tabs = [tab("first", 80), tab("older", 90), tab("last", 80), tab("oldest", 120)]
		expect(planTabLifecycle(tabs, now).sleep).toEqual(["oldest", "older"])
		expect(planTabLifecycle(tabs, now, tight).sleep).toEqual(["oldest", "older", "first", "last"])
		expect(tabs.map((item) => item.id)).toEqual(["first", "older", "last", "oldest"])
		const many = Array.from({ length: 50 }, (_, i) => tab(String(i), 30))
		expect(planTabLifecycle(many, now, critical).sleep).toHaveLength(6)
	})

	it("freezes only supported idle backgrounds and resumes busy pages even after hitting the limit", () => {
		const tabs = [
			tab("discard", 100, { state: "Frozen" }),
			tab("unsupported", 30),
			tab("already", 20, { state: "Frozen", canFreeze: true }),
			tab("freeze", 10, { canFreeze: true }),
			tab("next", 6, { canFreeze: true }),
			tab("recent", 1, { canFreeze: true }),
			tab("resume", 150, { state: "Frozen", awake: ["Call"], canFreeze: true }),
		]
		expect(planTabLifecycle(tabs, now)).toEqual({
			sleep: ["discard"],
			freeze: ["freeze"],
			resume: ["resume"],
		})
		expect(planTabLifecycle(tabs.slice(4), now).freeze).toEqual(["next"])
	})

	it("sleeps nothing with Memory Saver off until memory runs low", () => {
		const tabs = Array.from({ length: 60 }, (_, i) => tab(String(i), 600))
		expect(planTabLifecycle(tabs, now, large, "Off").sleep).toEqual([])
		expect(planTabLifecycle(tabs, now, small, "Off").sleep).toEqual([])
		expect(planTabLifecycle(tabs, now, critical, "Off").sleep).toHaveLength(6)
	})

	it("keeps half as many pages for half an hour with Memory Saver at its maximum", () => {
		expect(lifecyclePolicy(large, "Maximum")).toMatchObject({ budget: 24, idle: 30 * minute })
		expect(lifecyclePolicy(small, "Maximum")).toMatchObject({ budget: 4 })
		const idle = [tab("seen", 31)]
		expect(planTabLifecycle(idle, now, large, "Balanced").sleep).toEqual([])
		expect(planTabLifecycle(idle, now, large, "Maximum").sleep).toEqual(["seen"])
		expect(lifecyclePolicy(critical, "Maximum")).toEqual(lifecyclePolicy(critical, "Off"))
	})

	it("sleeps a heavy page seen a while ago before a light one seen a little earlier", () => {
		const mib = 1024 ** 2
		const tabs = [
			tab("light-old", 40, { memory: 20 * mib }),
			tab("heavy", 30, { memory: 400 * mib }),
			tab("mid", 20, { memory: 100 * mib }),
		]
		expect(sleepOrder(tabs).map((each) => each.id)).toEqual(["heavy", "light-old", "mid"])
		const over = [
			...tabs,
			...Array.from({ length: 6 }, (_, i) => tab(`active${i}`, 0, { state: "Active" })),
		]
		expect(planTabLifecycle(over, now, small).sleep).toEqual(["heavy", "light-old"])
	})

	it("takes a page it cannot measure to hold what Chrome assumes", () => {
		const mib = 1024 ** 2
		const tabs = [
			tab("unknown", 30),
			tab("small", 30, { memory: 10 * mib }),
			tab("big", 30, { memory: 200 * mib }),
		]
		expect(sleepOrder(tabs).map((each) => each.id)).toEqual(["big", "unknown", "small"])
	})

	const reasons: ReadonlyArray<AwakeReason> = [
		"Driven",
		"Closing",
		"Loading",
		"Waking",
		"Playing",
		"DevTools",
		"Typed",
		"Call",
		"Capture",
		"Device",
		"PictureInPicture",
	]
	it.each(reasons)("keeps a page awake, however long unseen and however short of memory: %s", (reason) => {
		const tabs = [tab("kept", 600, { awake: [reason] }), tab("idle", 600)]
		expect(planTabLifecycle(tabs, now).sleep).toEqual(["idle"])
		expect(planTabLifecycle(tabs, now, critical).sleep).toEqual(["idle"])
		expect(planTabLifecycle(tabs, now, critical, "Maximum").sleep).toEqual(["idle"])
		// A frozen page with a reason to be awake resumes, without taking an idle page's place in the pass.
		const frozen = [
			tab("kept", 600, { awake: [reason], state: "Frozen", canFreeze: true }),
			tab("idle", 600),
		]
		expect(planTabLifecycle(frozen, now)).toEqual({ sleep: ["idle"], freeze: [], resume: ["kept"] })
	})

	const quiet: AwakeSignals = {
		driven: false,
		closing: false,
		loading: false,
		waking: false,
		playing: false,
		devTools: false,
		pictured: false,
		notifications: false,
	}
	it.each([
		["driven", "Driven"],
		["closing", "Closing"],
		["loading", "Loading"],
		["waking", "Waking"],
		["playing", "Playing"],
		["devTools", "DevTools"],
		["pictured", "PictureInPicture"],
		["notifications", "Notifications"],
	] as const)("says why the browser keeps a page awake: %s is %s", (signal, reason) => {
		expect(awakeReasons(quiet)).toEqual([])
		expect(awakeReasons({ ...quiet, [signal]: true })).toEqual([reason])
	})

	it("takes a page that does not answer as one in use, and its answer as it gives it", () => {
		expect(refusal(undefined)).toEqual(["NoReply"])
		expect(refusal([])).toEqual([])
		expect(refusal(["Typed", "Call"])).toEqual(["Typed", "Call"])
	})

	it("asks a page that refused to sleep again only once the backoff has passed, to the millisecond", () => {
		const refusedAt = now - minute
		const tabs = [tab("refused", 600, { refusedAt }), tab("idle", 600)]
		expect(planTabLifecycle(tabs, now).sleep).toEqual(["idle"])
		expect(planTabLifecycle(tabs, refusedAt + REFUSAL_BACKOFF - 1).sleep).toEqual(["idle"])
		expect(planTabLifecycle(tabs, refusedAt + REFUSAL_BACKOFF).sleep).toEqual(["refused", "idle"])
		// It does not use up the pass: the next two pages still go.
		const many = [tab("refused", 600, { refusedAt }), tab("a", 600), tab("b", 600), tab("c", 600)]
		expect(planTabLifecycle(many, now).sleep).toEqual(["a", "b"])
	})

	it("lets what a page says of itself give way to memory pressure and four hours unseen, never a call", () => {
		const soft = ["BeforeUnload", "Notifications"] as const
		expect(holding(soft, false, SOFT_AWAKE_LIMIT - 1)).toEqual(soft)
		expect(holding(soft, false, SOFT_AWAKE_LIMIT)).toEqual([])
		expect(holding(soft, true, 0)).toEqual([])
		expect(holding(["Typed", "Call", "Capture", "NoReply", "BeforeUnload"], true, Infinity)).toEqual([
			"Typed",
			"Call",
			"Capture",
			"NoReply",
		])
		const critical = { total: 8 * gib, available: 0.25 * gib }
		const chat = [tab("chat", 200, { awake: ["Notifications"] })]
		expect(planTabLifecycle(chat, now).sleep).toEqual([])
		expect(planTabLifecycle(chat, now, critical).sleep).toEqual(["chat"])
	})

	it("asks a page unseen for its idle time, and not a minute sooner", () => {
		// 16 GB at Balanced sleeps a page unseen for two hours.
		const mid = { total: 16 * gib }
		expect(planTabLifecycle([tab("seen", 119)], now, mid).sleep).toEqual([])
		expect(planTabLifecycle([tab("seen", 120)], now, mid).sleep).toEqual(["seen"])
	})
})
