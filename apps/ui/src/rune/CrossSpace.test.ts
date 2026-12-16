import { expect, it } from "vitest"
import { Effect } from "effect"
import { EDGE_HOLD_MS, WHEEL_LINE_POINTS } from "../space-switch.ts"
import { runeFlow, waitForPatch } from "./flow.ts"

type Flow = Parameters<Parameters<typeof runeFlow>[0]>[0]

/** A second profile, made and left: the first is on screen and the second beside it. */
const twoProfiles = (flow: Flow) =>
	Effect.gen(function* () {
		const { browser, action } = flow
		const first = browser.state().activeProfileId
		action("NewProfile")
		yield* waitForPatch(() => expect(browser.state().profiles).toHaveLength(2))
		browser.run({ _tag: "CloseOverlay" })
		const second = browser.state().profiles.find((each) => each.id !== first)!.id
		browser.run({ _tag: "SelectProfile", id: first })
		yield* waitForPatch(() => expect(browser.state().activeProfileId).toBe(first))
		// The sidebar has both profiles' icons, the first one's lit, once its state has come.
		const name = browser.state().profiles.find((each) => each.id === first)!.name
		yield* waitForPatch(() => {
			const icons = [...flow.shell.nodes.values()].filter((n) =>
				n.attrs.class?.split(" ").includes("space"),
			)
			expect(icons).toHaveLength(2)
			expect(icons.find((n) => n.attrs.class?.includes("active"))?.attrs.label).toBe(name)
		})
		return { first, second }
	})

const nodeWith = (flow: Flow, test: (attrs: Readonly<Record<string, string>>) => boolean) =>
	waitForPatch(() => {
		const found = [...flow.shell.nodes.values()].find((n) => test(n.attrs))
		if (!found) throw new Error("Missing shell node")
		return found.id
	})

it("turns a sideways mouse wheel a line and more into the next profile, once per flick", () =>
	runeFlow((flow) =>
		Effect.gen(function* () {
			const { browser, shell, capture } = flow
			const { second } = yield* twoProfiles(flow)
			const viewport = yield* nodeWith(flow, (attrs) => attrs.class === "profile-viewport")
			capture("wheel-0-before")
			// A notch (one line) does nothing; a second within 50 ms goes over, and the rest of the flick waits.
			const notch = { id: viewport, kind: "swipe" as const, x: WHEEL_LINE_POINTS, y: 0, precise: false }
			expect(shell.input(notch)).toBe(true)
			expect(browser.state().activeProfileId).not.toBe(second)
			expect(shell.input(notch)).toBe(true)
			expect(shell.input(notch)).toBe(true)
			expect(shell.input(notch)).toBe(true)
			yield* waitForPatch(() => expect(browser.state().activeProfileId).toBe(second))
			capture("wheel-1-next")
			expect(browser.state().profiles).toHaveLength(2)
		}),
	))

it("goes over to the next profile while a dragged tab is held at the sidebar's edge, and moves it there", () =>
	runeFlow(
		(flow) =>
			Effect.gen(function* () {
				const { browser, shell, capture } = flow
				const { second } = yield* twoProfiles(flow)
				const id = browser.openTab("https://travel.example/", true, "Today")
				const row = yield* nodeWith(flow, (attrs) => attrs.label === "travel.example")
				expect(shell.input({ id: row, kind: "dragstart" })).toBe(true)
				const edge = yield* nodeWith(
					flow,
					(attrs) => attrs.class?.startsWith("sidebar-edge-drop next") === true,
				)
				expect(shell.input({ id: edge, kind: "dragover", x: 2, y: 200 })).toBe(true)
				yield* waitForPatch(() => expect(shell.nodes.get(edge)?.attrs.class).toContain("held"))
				capture("edge-0-held")
				yield* Effect.sleep(`${EDGE_HOLD_MS + 150} millis`)
				yield* waitForPatch(() => expect(browser.state().activeProfileId).toBe(second))
				capture("edge-1-next-profile")
				const landed = yield* nodeWith(
					flow,
					(attrs) => attrs.class?.startsWith("sidebar-edge-drop previous") === true,
				)
				expect(shell.input({ id: landed, kind: "drop", x: 2, y: 200 })).toBe(true)
				yield* waitForPatch(() => {
					expect(browser.state().tabs.some((tab) => tab.url === "https://travel.example/")).toBe(
						true,
					)
					expect(browser.state().tabs.some((tab) => tab.id === id)).toBe(false)
				})
				capture("edge-2-moved")
			}),
		{ desktop: { ask: () => Effect.succeed(0) } },
	))
