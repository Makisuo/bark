import type { FloatingCover } from "@bark/engine"
import { FLOATING_HIDE_MS, FLOATING_REVEAL_MS } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { makeFloatingSidebar } from "./floating-sidebar.ts"

/**
 * The floating sidebar with a window that records its covers and a display link the test steps: `tick`
 * advances the slide under way to `progress`.
 */
const setup = (
	options: {
		readonly reduced?: boolean
		readonly docked?: boolean
		readonly floats?: boolean
		readonly pageFullScreen?: () => boolean
	} = {},
) => {
	const covers: Array<FloatingCover | null> = []
	const lefts: number[] = []
	let published = 0
	let slide: { duration: number; move: (progress: number) => number; stopped: boolean } | undefined
	const floating = makeFloatingSidebar({
		window: {
			contentSize: () => ({ width: 1100, height: 800 }),
			setFloatingSidebar: (cover) => covers.push(cover),
		},
		desktop: {
			prefersReducedMotion: () => options.reduced ?? false,
			floatsSidebar: options.floats ?? true,
			animateFloatingSidebar: (duration, move) => {
				const current = { duration, move, stopped: false }
				slide = current
				lefts.push(move(0))
				return () => {
					current.stopped = true
				}
			},
		},
		sidebarWidth: () => 264,
		docked: () => options.docked ?? false,
		pageFullScreen: options.pageFullScreen ?? (() => false),
		closing: () => false,
		whole: () => [],
		publish: () => {
			published += 1
		},
	})
	const tick = (progress: number) => {
		if (slide === undefined || slide.stopped) throw new Error("No slide under way")
		lefts.push(slide.move(progress))
	}
	return { floating, covers, lefts, tick, slide: () => slide, published: () => published }
}

describe("the floating sidebar's slide", () => {
	it("comes out on the spring, covering the window where it is, and the UI hears it floats", () => {
		const { floating, covers, lefts, tick, slide, published } = setup()
		floating.show()
		expect(floating.floating()).toBe(true)
		expect(published()).toBe(1)
		expect(slide()?.duration).toBe(FLOATING_REVEAL_MS)
		// Out of sight at its start: no cover yet.
		expect(lefts[0]).toBe(-264)
		expect(covers[0]).toBeNull()
		tick(0.25)
		tick(0.5)
		tick(1)
		// It swings past its place on the way, then rests 5 pt in.
		expect(Math.max(...lefts)).toBeGreaterThan(5)
		expect(lefts.at(-1)).toBe(5)
		expect(covers.at(-1)).toEqual({ x: 5, y: 5, width: 264, height: 790, radius: 12, whole: [] })
	})

	it("goes away on Arc's 102 ms curve, and stops floating once it is out of sight", () => {
		const { floating, covers, tick, slide, published } = setup()
		floating.show()
		tick(1)
		floating.hide()
		expect(slide()?.duration).toBe(FLOATING_HIDE_MS)
		expect(floating.floating()).toBe(true)
		tick(0.5)
		const halfway = covers.at(-1)
		expect(halfway?.x).toBeLessThan(5)
		expect(halfway?.x).toBeGreaterThan(-264)
		tick(1)
		expect(covers.at(-1)).toBeNull()
		expect(floating.floating()).toBe(false)
		expect(published()).toBe(2)
	})

	it("turns back from where it is when the pointer returns as it goes", () => {
		const { floating, lefts, tick } = setup()
		floating.show()
		tick(1)
		floating.hide()
		tick(0.5)
		const turned = lefts.at(-1) ?? 0
		floating.show()
		// The spring starts where the hide left it, not out of sight.
		expect(lefts.at(-1)).toBe(turned)
		tick(1)
		expect(lefts.at(-1)).toBe(5)
		expect(floating.floating()).toBe(true)
	})

	it("comes out at once with Reduce Motion, telling the clock's line where it is", () => {
		const { floating, covers, lefts, slide } = setup({ reduced: true })
		floating.show()
		expect(slide()).toMatchObject({ duration: 0, stopped: true })
		expect(lefts).toEqual([5])
		expect(covers).toEqual([{ x: 5, y: 5, width: 264, height: 790, radius: 12, whole: [] }])
	})

	it("doesn't come out while the sidebar shows beside the page, and ⌘S takes it in at once", () => {
		const docked = setup({ docked: true })
		docked.floating.show()
		expect(docked.floating.floating()).toBe(false)
		const { floating, covers, tick } = setup()
		floating.show()
		tick(1)
		floating.dock()
		expect(floating.floating()).toBe(false)
		expect(covers.at(-1)).toBeNull()
	})

	it("doesn't come out over a page in its own full screen (a video)", () => {
		const { floating, covers, slide, published } = setup({ pageFullScreen: () => true })
		floating.show()
		expect(floating.floating()).toBe(false)
		expect(slide()).toBeUndefined()
		expect(covers).toEqual([])
		expect(published()).toBe(0)
	})

	it("stays hidden where the host cannot cut the pages for it", () => {
		const { floating, covers, slide, published } = setup({ floats: false })
		floating.show()
		expect(floating.floating()).toBe(false)
		expect(slide()).toBeUndefined()
		expect(covers).toEqual([])
		expect(published()).toBe(0)
	})
})
