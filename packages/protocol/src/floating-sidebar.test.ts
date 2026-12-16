import { describe, expect, it } from "vitest"
import {
	FLOATING_BESIDE_WAIT_MS,
	FLOATING_EDGE_IDLE,
	FLOATING_MARGIN,
	FLOATING_OFF_EDGE_WAIT_MS,
	FLOATING_REVEAL_MS,
	FLOATING_RELEASE_WAIT_MS,
	FLOATING_REVEAL_WAIT_MS,
	type FloatingEdge,
	type FloatingEdgeContext,
	type FloatingEdgeEffect,
	type FloatingEdgeInput,
	floatingKeep,
	floatingOffset,
	floatingRest,
	floatingSpringAt,
	fromSidebarEdge,
	leftThroughEdge,
	stepFloatingEdge,
} from "./floating-sidebar.ts"
import { SIDEBAR_MAX_WIDTH } from "./sidebar.ts"

const context: FloatingEdgeContext = { sidebarWidth: 264, held: false, covered: false, key: true }
/** A menu, the palette or a sheet over the window: it holds the sidebar out, and has the pointer. */
const covered: FloatingEdgeContext = { ...context, held: true, covered: true }

/**
 * Runs `inputs` one after another from the idle edge, with the clock as the timer would keep it: a wait asked
 * for comes back as `Waited` once `ms` has passed, unless the input at that time came first. Each input is
 * `[at, input]`, at in ms. Returns the edge and every effect other than `None`, with when it was asked for.
 */
const run = (
	inputs: ReadonlyArray<readonly [number, FloatingEdgeInput]>,
	options: { readonly until?: number; readonly context?: FloatingEdgeContext } = {},
) => {
	let edge: FloatingEdge = FLOATING_EDGE_IDLE
	let due: number | null = null
	const effects: Array<readonly [number, FloatingEdgeEffect["_tag"]]> = []
	const apply = (now: number, input: FloatingEdgeInput) => {
		const step = stepFloatingEdge(edge, input, options.context ?? context)
		edge = step.edge
		if (step.effect._tag === "Wait") due = now + step.effect.ms
		if (step.effect._tag === "Show") due = step.effect.wait === undefined ? null : now + step.effect.wait
		if (step.effect._tag !== "None") effects.push([now, step.effect._tag])
	}
	const end = options.until ?? (inputs.at(-1)?.[0] ?? 0) + 1000
	const queue = [...inputs]
	while (queue.length > 0 || (due !== null && due <= end)) {
		const next = queue[0]
		if (due !== null && (next === undefined || due < next[0])) {
			const now = due
			due = null
			apply(now, { _tag: "Waited" })
			continue
		}
		if (next === undefined) break
		queue.shift()
		apply(next[0], next[1])
	}
	return { edge, effects }
}

describe("the floating sidebar's motion", () => {
	it("starts at rest out of sight, swings ~2 % past its place and settles there", () => {
		expect(floatingSpringAt(0)).toBe(0)
		const samples = Array.from({ length: 400 }, (_, ms) => floatingSpringAt(ms / 1000))
		const peak = Math.max(...samples)
		expect(peak).toBeGreaterThan(1.01)
		expect(peak).toBeLessThan(1.03)
		// Arc's right edge read 271–274 of 270 from ~117 ms on.
		expect(samples.indexOf(peak)).toBeGreaterThan(100)
		expect(samples.indexOf(peak)).toBeLessThan(170)
		const travel = SIDEBAR_MAX_WIDTH + FLOATING_MARGIN
		expect(Math.abs(1 - floatingSpringAt(FLOATING_REVEAL_MS / 1000)) * travel).toBeLessThan(0.34)
	})

	it("follows Arc's frames for a 264 pt sidebar", () => {
		// The right edge every 8.3 ms from the frame the reveal starts, one frame missing (`null`). The fit was
		// within 9 pt with the first frame's own offset in the frame, which these samples don't give: from the
		// frame itself it is within 15.
		const arc = [2, 64, 99, 132, 162, 188, 209, 227, 241, null, 260, 265, 269, 271, 273]
		arc.forEach((edge, frame) => {
			if (edge === null) return
			const ours = 270 * floatingSpringAt((frame * 1000) / 120 / 1000)
			expect(Math.abs(ours - edge)).toBeLessThan(15)
		})
	})

	it("rests the sidebar its margin in from the window, and starts it out of sight", () => {
		const frame = { width: 1100, height: 800, sidebarWidth: 264, side: "Left" } as const
		expect(floatingRest(frame)).toEqual({ x: 5, y: 5, width: 264, height: 790 })
		expect(floatingRest({ ...frame, side: "Right" })).toEqual({ x: 831, y: 5, width: 264, height: 790 })
		expect(floatingOffset(264, 0)).toBe(-264)
		expect(floatingOffset(264, 1)).toBe(5)
		// Arc lets a 264 pt sidebar go at x ≈ 345.
		expect(floatingKeep(264)).toBe(345)
	})
})

describe("leaving through the window's edge", () => {
	it("counts a pointer last seen by the side, under the traffic lights", () => {
		expect(leftThroughEdge(2, 400)).toBe(true)
		// Thrown at 1,500 pt/s: last seen 12 pt in.
		expect(leftThroughEdge(12, 400)).toBe(true)
		expect(leftThroughEdge(60, 400)).toBe(false)
		// Arc brings nothing out for a pointer leaving at y 8, 15 or 30.
		expect(leftThroughEdge(2, 15)).toBe(false)
		// Arc's zone runs on under the window's foot.
		expect(leftThroughEdge(10, 795)).toBe(true)
	})

	it("mirrors the edge for a sidebar on the right", () => {
		expect(fromSidebarEdge("Right", 1100, 1098)).toBe(2)
		expect(fromSidebarEdge("Left", 1100, 2)).toBe(2)
		expect(leftThroughEdge(fromSidebarEdge("Right", 1100, 1098), 400)).toBe(true)
		expect(leftThroughEdge(fromSidebarEdge("Right", 1100, 2), 400)).toBe(false)
	})
})

describe("the hidden sidebar's edge", () => {
	it("brings the sidebar out once the pointer has rested in the strip", () => {
		const { edge, effects } = run([[0, { _tag: "EnteredStrip" }]])
		expect(effects).toEqual([
			[0, "Wait"],
			[FLOATING_REVEAL_WAIT_MS, "Show"],
		])
		expect(edge.phase).toBe("Shown")
	})

	it("shows nothing for an edge brushed for ~80 ms", () => {
		const { edge, effects } = run([
			[0, { _tag: "EnteredStrip" }],
			[80, { _tag: "LeftStrip", edge: 40, y: 200 }],
		])
		expect(effects).toEqual([[0, "Wait"]])
		expect(edge.phase).toBe("Idle")
	})

	it("starts the wait over each time the pointer comes back to the strip", () => {
		const { effects } = run([
			[0, { _tag: "EnteredStrip" }],
			[100, { _tag: "LeftStrip", edge: 40, y: 200 }],
			[110, { _tag: "EnteredStrip" }],
		])
		expect(effects).toEqual([
			[0, "Wait"],
			[110, "Wait"],
			[110 + FLOATING_REVEAL_WAIT_MS, "Show"],
		])
	})

	it("brings it out for a pointer thrown past the window's edge, resting beside the window", () => {
		const { edge, effects } = run([[0, { _tag: "LeftWindow", edge: 14, y: 400 }]], {
			until: FLOATING_OFF_EDGE_WAIT_MS + 10,
		})
		expect(effects).toEqual([
			[0, "Wait"],
			[FLOATING_OFF_EDGE_WAIT_MS, "Show"],
		])
		// Beside the window it stays out, a while.
		expect(edge.phase).toBe("Beside")
	})

	it("sends it away if the pointer thrown past the edge doesn't come back (Bark on the right of the screen)", () => {
		const { edge, effects } = run([[0, { _tag: "LeftWindow", edge: 14, y: 400 }]], { until: 60_000 })
		expect(effects).toEqual([
			[0, "Wait"],
			[FLOATING_OFF_EDGE_WAIT_MS, "Show"],
			[FLOATING_OFF_EDGE_WAIT_MS + FLOATING_BESIDE_WAIT_MS, "Hide"],
		])
		expect(edge).toEqual(FLOATING_EDGE_IDLE)
		// Back in the window in time, it stays.
		const back = run(
			[
				[0, { _tag: "LeftWindow", edge: 14, y: 400 }],
				[FLOATING_OFF_EDGE_WAIT_MS + 200, { _tag: "EnteredWindow", edge: 2, y: 400 }],
			],
			{ until: 60_000 },
		)
		expect(back.edge.phase).toBe("Shown")
		expect(back.effects.map(([, tag]) => tag)).toEqual(["Wait", "Show"])
	})

	it("brings nothing out in a window that isn't key", () => {
		const away = { ...context, key: false }
		expect(run([[0, { _tag: "EnteredStrip" }]], { context: away }).effects).toEqual([])
		expect(run([[0, { _tag: "LeftWindow", edge: 14, y: 400 }]], { context: away }).effects).toEqual([])
	})

	it("shows nothing for a pointer out and back over the page within the wait", () => {
		const { edge, effects } = run([
			[0, { _tag: "LeftWindow", edge: 3, y: 400 }],
			[30, { _tag: "EnteredWindow", edge: 60, y: 400 }],
		])
		expect(effects).toEqual([[0, "Wait"]])
		expect(edge.phase).toBe("Idle")
	})

	it("brings nothing out for a pointer leaving through the top, or from the middle of the page", () => {
		expect(run([[0, { _tag: "LeftWindow", edge: 3, y: 10 }]]).effects).toEqual([])
		expect(run([[0, { _tag: "LeftWindow", edge: 500, y: 400 }]]).effects).toEqual([])
	})
})

describe("the floating sidebar", () => {
	const out: ReadonlyArray<readonly [number, FloatingEdgeInput]> = [[0, { _tag: "EnteredStrip" }]]
	const shownAt = FLOATING_REVEAL_WAIT_MS

	it("stays out while the pointer is over it and its slack, and goes past that", () => {
		const { edge, effects } = run([
			...out,
			[200, { _tag: "EnteredKeep" }],
			[300, { _tag: "LeftKeep", edge: 345, y: 400 }],
		])
		expect(effects).toEqual([
			[0, "Wait"],
			[shownAt, "Show"],
			[300, "Hide"],
		])
		expect(edge).toEqual(FLOATING_EDGE_IDLE)
	})

	it("keeps out for a pointer short of Arc's 81 pt past the sidebar", () => {
		const { edge } = run([...out, [300, { _tag: "LeftKeep", edge: 340, y: 400 }]])
		expect(edge.phase).toBe("Shown")
	})

	it("stays out while the pointer is beside the window, and goes once it comes back over the page", () => {
		const beside = run([...out, [300, { _tag: "LeftWindow", edge: 2, y: 400 }]], { until: 400 })
		expect(beside.edge.phase).toBe("Beside")
		const back = run([
			...out,
			[300, { _tag: "LeftWindow", edge: 2, y: 400 }],
			[400, { _tag: "EnteredWindow", edge: 700, y: 400 }],
		])
		expect(back.effects.at(-1)).toEqual([400, "Hide"])
		const over = run([
			...out,
			[300, { _tag: "LeftWindow", edge: 2, y: 400 }],
			[400, { _tag: "EnteredWindow", edge: 100, y: 400 }],
		])
		expect(over.edge.phase).toBe("Shown")
	})

	it("goes a while after the pointer left through the window's edge and stayed away", () => {
		const { edge, effects } = run([...out, [300, { _tag: "LeftWindow", edge: 2, y: 400 }]], {
			until: 60_000,
		})
		expect(effects.at(-1)).toEqual([300 + FLOATING_BESIDE_WAIT_MS, "Hide"])
		expect(edge).toEqual(FLOATING_EDGE_IDLE)
	})

	it("goes when the window stops being key (another app clicked), or once a menu from it closes", () => {
		const blurred = run([...out, [300, { _tag: "Blurred" }]])
		expect(blurred.effects.at(-1)).toEqual([300, "Hide"])
		expect(blurred.edge).toEqual(FLOATING_EDGE_IDLE)
		const beside = run([
			...out,
			[300, { _tag: "LeftWindow", edge: 2, y: 400 }],
			[500, { _tag: "Blurred" }],
		])
		expect(beside.effects.at(-1)).toEqual([500, "Hide"])
		// Blurred during the wait: nothing comes out.
		const waiting = run([
			[0, { _tag: "EnteredStrip" }],
			[50, { _tag: "Blurred" }],
		])
		expect(waiting.effects).toEqual([[0, "Wait"]])
		expect(waiting.edge).toEqual(FLOATING_EDGE_IDLE)
		// Blurred with a menu from it up: the menu decides, and it goes when that closes with the window not key.
		const shown: FloatingEdge = { phase: "Shown", pendingHide: false }
		const menu = stepFloatingEdge(shown, { _tag: "Blurred" }, { ...covered, key: false })
		expect(menu).toEqual({ edge: shown, effect: { _tag: "None" } })
		const closed = stepFloatingEdge(menu.edge, { _tag: "Released" }, { ...context, key: false })
		expect(closed).toEqual({ edge: FLOATING_EDGE_IDLE, effect: { _tag: "Hide" } })
	})

	it("goes as the pointer leaves the window through its top", () => {
		const { effects } = run([...out, [300, { _tag: "LeftWindow", edge: 120, y: 2 }]])
		expect(effects.at(-1)).toEqual([300, "Hide"])
	})

	it("waits on a menu, a drag or a rename, and goes once it is over with the pointer away", () => {
		const held = { ...context, held: true }
		const step = (edge: FloatingEdge, input: FloatingEdgeInput, c = held) =>
			stepFloatingEdge(edge, input, c)
		const shown: FloatingEdge = { phase: "Shown", pendingHide: false }
		const pending = step(shown, { _tag: "LeftKeep", edge: 600, y: 400 })
		expect(pending.effect._tag).toBe("None")
		expect(pending.edge.pendingHide).toBe(true)
		// Still held: nothing yet.
		expect(step(pending.edge, { _tag: "Released" }).effect._tag).toBe("None")
		// Released, it waits a moment: the surface that held it had the pointer, which Rune hears again only
		// once it moves.
		const released = step(pending.edge, { _tag: "Released" }, context)
		expect(released.effect).toEqual({ _tag: "Wait", ms: FLOATING_RELEASE_WAIT_MS })
		expect(released.edge.phase).toBe("Releasing")
		expect(step(released.edge, { _tag: "Waited" }, context).effect._tag).toBe("Hide")
		// The pointer turns up over it in that moment: it stays.
		const found = step(released.edge, { _tag: "EnteredKeep" }, context)
		expect(found.edge).toEqual({ phase: "Shown", pendingHide: false })
		expect(step(found.edge, { _tag: "Waited" }, context).effect._tag).toBe("None")
		// The pointer came back before the menu closed: it stays.
		const back = step(pending.edge, { _tag: "EnteredKeep" })
		expect(step(back.edge, { _tag: "Released" }, context).effect._tag).toBe("None")
	})

	it("waits on a hold that starts again before it went, as a rename chosen from the menu", () => {
		const held = { ...context, held: true }
		const releasing: FloatingEdge = { phase: "Releasing", pendingHide: false }
		const waited = stepFloatingEdge(releasing, { _tag: "Waited" }, held)
		expect(waited).toEqual({ edge: { phase: "Shown", pendingHide: true }, effect: { _tag: "None" } })
		// The rename ends with the pointer still away: it goes after its moment.
		const released = stepFloatingEdge(waited.edge, { _tag: "Released" }, context)
		expect(released.edge.phase).toBe("Releasing")
	})

	it("stays out under a still pointer when a menu opened from it closes", () => {
		const shown: FloatingEdge = { phase: "Shown", pendingHide: false }
		// The menu takes the pointer, over the sidebar or near the edge: Rune hears it leave the window there.
		for (const x of [18, 120, 300]) {
			const left = stepFloatingEdge(shown, { _tag: "LeftWindow", edge: x, y: 200 }, covered)
			expect(left).toEqual({ edge: shown, effect: { _tag: "None" } })
			// The menu closes and the pointer hasn't moved: nothing to do.
			const closed = stepFloatingEdge(left.edge, { _tag: "Released" }, context)
			expect(closed).toEqual({ edge: shown, effect: { _tag: "None" } })
		}
		// The pointer went off over the page while the menu was open: Rune hears it come back there as it moves.
		const moved = stepFloatingEdge(shown, { _tag: "EnteredWindow", edge: 700, y: 300 }, context)
		expect(moved).toEqual({ edge: FLOATING_EDGE_IDLE, effect: { _tag: "Hide" } })
		// Or over the sidebar: it stays.
		expect(stepFloatingEdge(shown, { _tag: "EnteredWindow", edge: 100, y: 300 }, context).edge).toEqual(
			shown,
		)
	})

	it("brings nothing out while a surface over the window holds the pointer", () => {
		const held = covered
		// The command bar opens with the pointer near the edge, and Rune hears the pointer leave there.
		const off = run([[0, { _tag: "LeftWindow", edge: 15, y: 400 }]], { context: held })
		expect(off.effects).toEqual([])
		const strip = run([[0, { _tag: "EnteredStrip" }]], { context: held })
		expect(strip.effects).toEqual([])
		// It opened during the wait.
		const waiting = stepFloatingEdge({ phase: "Waiting", pendingHide: false }, { _tag: "Waited" }, held)
		expect(waiting).toEqual({ edge: FLOATING_EDGE_IDLE, effect: { _tag: "None" } })
	})

	it("goes when the pointer leaves the strip straight past the sidebar, before the sidebar heard it", () => {
		const { effects } = run([
			[0, { _tag: "EnteredStrip" }],
			[FLOATING_REVEAL_WAIT_MS + 10, { _tag: "LeftStrip", edge: 500, y: 300 }],
		])
		expect(effects.at(-1)).toEqual([FLOATING_REVEAL_WAIT_MS + 10, "Hide"])
		const near = run([
			[0, { _tag: "EnteredStrip" }],
			[FLOATING_REVEAL_WAIT_MS + 10, { _tag: "LeftStrip", edge: 100, y: 300 }],
		])
		expect(near.edge.phase).toBe("Shown")
	})

	it("is gone once the sidebar is shown beside the page", () => {
		const { edge } = run([...out, [300, { _tag: "Docked" }]])
		expect(edge).toEqual(FLOATING_EDGE_IDLE)
	})
})
