import { MIN_PANE_LENGTH, NO_LINK_KEYS, SplitDropTarget } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { runeFlow, waitForPatch } from "./flow.ts"

// Split View's Arc parity from end to end in both Rune surfaces, with a capture of the shell at its steps.
// The drop preview is the overlay's, laid over the page, which a capture of the whole window misplaces, so
// it is checked and not captured. Each flow keeps to a few captures, which take a while each.

type Flow = Parameters<Parameters<typeof runeFlow>[0]>[0]

/** The shell's panes as its surface has them, so a capture waits for the shell to draw what changed. */
const panesIn = ({ shell }: Flow) =>
	[...shell.nodes.values()].filter((n) => n.attrs.class?.split(" ").includes("split-pane"))
const treeOf = ({ shell }: Flow) => JSON.stringify([...shell.nodes.values()])

/** Three tabs, the last two side by side. */
const seed = ({ browser }: Flow) => {
	const right = browser.openTab("https://right.example/", true, "Today")
	const third = browser.openTab("https://third.example/", true, "Today")
	const left = browser.openTab("https://left.example/", true, "Today")
	browser.run({ _tag: "SplitWithTab", id: right, side: "Right" })
	return { left, right, third, split: () => browser.state().splits[0] }
}

it("flips a split to stacked panes and expands the focused one", () =>
	runeFlow((flow) =>
		Effect.gen(function* () {
			const { action, shell, capture } = flow
			const { split } = seed(flow)
			const panes = () =>
				[...shell.nodes.values()].find((n) => n.attrs.class?.startsWith("split-panes"))
			yield* waitForPatch(() => expect(panes()?.attrs.class).toBe("split-panes"))
			capture("01-side-by-side")
			action("FlipSplit")
			yield* waitForPatch(() => expect(panes()?.attrs.class).toBe("split-panes vertical"))
			capture("02-stacked")
			action("FlipSplit")
			yield* waitForPatch(() => expect(panes()?.attrs.class).toBe("split-panes"))
			const even = treeOf(flow)
			action("ExpandSplitPane")
			yield* waitForPatch(() => expect(split()?.sizes[0]).toBeLessThan(0.5))
			expect(split()?.sizes[0]).toBeGreaterThan(MIN_PANE_LENGTH / 1440)
			yield* waitForPatch(() => expect(treeOf(flow)).not.toBe(even))
			capture("03-expanded")
		}),
	))

it("shows where a dragged tab lands, between panes or in a pane's place", () =>
	runeFlow((flow) =>
		Effect.gen(function* () {
			const { browser, overlay, capture } = flow
			const { left, right, third, split } = seed(flow)
			yield* waitForPatch(() => expect(panesIn(flow)).toHaveLength(2))
			browser.run({ _tag: "BeganTabDrag", id: third })
			const between = SplitDropTarget.cases.Insert.make({ index: 1, orientation: "Horizontal" })
			browser.run({ _tag: "HoverSplitDrop", target: between })
			const preview = () =>
				[...overlay.nodes.values()].find((n) => n.attrs.class?.startsWith("split-drop-preview"))
			yield* waitForPatch(() => expect(preview()?.attrs.class).toBe("split-drop-preview insert"))
			browser.run({ _tag: "HoverSplitDrop", target: SplitDropTarget.cases.Replace.make({ index: 0 }) })
			yield* waitForPatch(() => expect(preview()?.attrs.class).toBe("split-drop-preview replace"))
			browser.run({ _tag: "DropInSplit", id: third, target: between })
			yield* waitForPatch(() => expect(split()?.tabs).toEqual([left, third, right]))
			yield* waitForPatch(() => expect(panesIn(flow)).toHaveLength(3))
			capture("04-three-panes")
		}),
	))

it("opens an ⌥-clicked link at the end of the split", () =>
	runeFlow((flow) =>
		Effect.gen(function* () {
			const { memory, capture } = flow
			const { split } = seed(flow)
			yield* waitForPatch(() => expect(panesIn(flow)).toHaveLength(2))
			const page = memory.commands.findLast(
				(cmd) => cmd.op === "navigate" && cmd.url === "https://left.example/",
			)
			// A person's ⌥ press on the page, then the link script's click (`link-page.ts`).
			const keys = { ...NO_LINK_KEYS, alt: true }
			if (page !== undefined && "id" in page) {
				memory.emit({ _tag: "Pressed", id: page.id, ...keys })
				memory.emit({
					_tag: "Message",
					id: page.id,
					channel: Channel.link,
					payload: { _tag: "Click", url: "https://linked.example/", keys },
				})
			}
			yield* waitForPatch(() => expect(split()?.tabs).toHaveLength(3))
			yield* waitForPatch(() => expect(panesIn(flow)).toHaveLength(3))
			capture("05-option-click")
		}),
	))
