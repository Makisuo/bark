import {
	FLOATING_HIDE_CURVE,
	FLOATING_HIDE_MS,
	FLOATING_REVEAL_MS,
	floatingOffset,
	floatingSpringAt,
} from "@bark/protocol"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { cubicBezier } from "../../../shell/src/layout.ts"
import { runeFlow, waitForPatch } from "./flow.ts"

/** A frame at 120 Hz, so the captures show the slide as ProMotion draws it. */
const FRAME_MS = 1000 / 120
const hide = cubicBezier(...FLOATING_HIDE_CURVE)

it(
	"brings the hidden sidebar out from the edge zones Rune hears, and slides it away past its slack",
	() =>
		runeFlow(({ browser, action, shell, captureShell }) =>
			Effect.gen(function* () {
				action("ToggleSidebar")
				yield* waitForPatch(() => expect(browser.state().sidebarVisible).toBe(false))
				const zone = (name: string) =>
					waitForPatch(() => {
						const item = [...shell.nodes.values()].find((n) =>
							String(n.attrs.class ?? "")
								.split(" ")
								.includes(name),
						)
						if (!item) throw new Error("Missing edge zone " + name)
						return item.id
					})
				const strip = yield* zone("edge-strip")
				expect(shell.input({ id: strip, kind: "mouseenter", x: 2, y: 300 })).toBe(true)
				yield* waitForPatch(() => expect(browser.state().sidebarFloating).toBe(true))
				const floating = yield* waitForPatch(() => {
					const sidebar = [...shell.nodes.values()].find((n) => n.attrs.floating !== undefined)
					if (!sidebar) throw new Error("The sidebar is not floating")
					return sidebar
				})
				expect(floating.attrs).toMatchObject({ floating: "5", radius: "12", clip: "1" })
				const width = browser.state().sidebarWidth
				for (let t = 0, frame = 0; t <= FLOATING_REVEAL_MS; t += FRAME_MS, frame++)
					captureShell("floating-in-" + String(frame).padStart(3, "0"), [
						"floating " + floatingOffset(width, floatingSpringAt(t / 1000)),
					])

				expect(shell.input({ id: strip, kind: "mouseleave", x: 120, y: 300 })).toBe(true)
				expect(shell.input({ id: floating.id, kind: "mouseenter", x: 120, y: 300 })).toBe(true)
				expect(shell.input({ id: floating.id, kind: "mouseleave", x: 300, y: 300 })).toBe(true)
				const slack = yield* zone("edge-slack")
				expect(shell.input({ id: slack, kind: "mouseenter", x: 300, y: 300 })).toBe(true)
				expect(shell.input({ id: slack, kind: "mouseleave", x: 700, y: 300 })).toBe(true)
				for (let t = 0, frame = 0; t <= FLOATING_HIDE_MS + FRAME_MS; t += FRAME_MS, frame++)
					captureShell("floating-out-" + String(frame).padStart(3, "0"), [
						"floating " + floatingOffset(width, 1 - hide(Math.min(1, t / FLOATING_HIDE_MS))),
					])
				yield* waitForPatch(() => expect(browser.state().sidebarFloating).toBe(false))
				yield* waitForPatch(() =>
					expect([...shell.nodes.values()].some((n) => n.attrs.floating !== undefined)).toBe(false),
				)
			}),
		),
	// Each capture renders a frame with the Rune binary, when `BARK_RUNE_CAPTURE` asks for them.
	120_000,
)
