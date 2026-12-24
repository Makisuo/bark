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

it("clears the sidebar gap and previews the new pane over the original page until release", () =>
	runeFlow((flow) =>
		Effect.gen(function* () {
			const { browser, shell, overlay, capture, memory } = flow
			memory.answerThumbnail("cGFnZQ==")
			browser.openTab("https://home.example/", true, "Favorite")
			const notes = browser.openTab("https://notes.example/", true, "Today")
			const guide = browser.openTab("https://guide.example/", true, "Today")
			const find = (name: string) =>
				[...shell.nodes.values()].find((n) => n.attrs.class?.split(" ").includes(name))
			const button = yield* waitForPatch(() => {
				const tab = [...shell.nodes.values()].find((n) => n.attrs.label === "notes.example")
				if (!tab?.attrs.dragSource) throw new Error("Missing draggable notes tab")
				return tab
			})
			const id = Number(button.attrs.dragSource)
			shell.input({ kind: "click", id: button.id })
			shell.input({ kind: "dragstart", id })
			yield* waitForPatch(() => {
				expect(browser.state().overlay?._tag).toBe("SplitDrop")
				expect(browser.activeTabId()).toBe(guide)
				expect(find("favorites-zone")).toBeDefined()
			})
			shell.input({ kind: "dragover", id: find("favorites-zone")!.id, x: 20, y: 10 })
			yield* waitForPatch(() => expect(find("favorite-gap")).toBeDefined())

			const point = {
				id: find("split-panes")!.id,
				value: "split-panes",
				x: 1380,
				y: 450,
				rect: [260, 8, 1440, 900],
			} as const
			const card = () => [...overlay.nodes.values()].find((n) => n.attrs.class === "split-drop-card")
			const image = () => [...overlay.nodes.values()].find((n) => n.attrs.class === "split-drop-image")
			const page = browser.contentsOf(guide)!.id
			const bounds = () => {
				const cmd = memory.commands.findLast((c) => c.op === "bounds" && c.id === page)
				return cmd?.op === "bounds" ? cmd.rect : undefined
			}
			const initial = bounds()!
			const middle = { kind: "dragover" as const, ...point, x: 720 }
			shell.input(middle)
			yield* waitForPatch(() => {
				expect(card()?.attrs).toMatchObject({ left: "513", top: "346", width: "440", height: "275" })
				expect(card()?.attrs.hidden).toBeUndefined()
				expect(image()?.attrs.src).toMatch(/^bark-snapshot:/)
				expect(find("drag-ghost")?.attrs.opacity).toBe("0")
				expect(find("favorite-gap")).toBeUndefined()
			})
			const picture = image()!.id
			shell.input({ kind: "dragover", ...point })
			yield* waitForPatch(() => {
				expect(find("favorite-gap")).toBeUndefined()
				const pane = [...overlay.nodes.values()].find(
					(n) => n.attrs.class === "split-drop-preview insert",
				)
				expect(pane?.attrs).toMatchObject({ left: "724", width: "716", height: "900" })
				expect(overlay.nodes.get(pane!.children[0]!)?.text).toBe("Split right")
			})
			expect(card()?.attrs).toMatchObject({ left: "724", width: "716", settle: "1" })
			expect(image()?.id).toBe(picture)
			expect(bounds()!.width).toBeLessThan(initial.width)
			expect(browser.state().splits).toHaveLength(0)
			shell.input(middle)
			yield* waitForPatch(() => expect(card()?.attrs.width).toBe("440"))
			expect(bounds()).toEqual(initial)
			shell.input({ kind: "drop", ...point })
			shell.input({ kind: "dragend", id })
			yield* waitForPatch(() => {
				expect(browser.state().splits[0]?.tabs).toEqual([guide, notes])
				expect(panesIn(flow)).toHaveLength(2)
				expect(browser.state().overlay).toBeNull()
			})
			expect(browser.state().tabs.find((t) => t.id === notes)?.snapshot).toBeNull()
			capture("split-right")
		}).pipe(Effect.scoped),
	))

it("shows where a dragged tab lands, between panes or in a pane's place", () =>
	runeFlow((flow) =>
		Effect.gen(function* () {
			const { browser, overlay, capture, memory } = flow
			const { left, right, third, split } = seed(flow)
			yield* waitForPatch(() => expect(panesIn(flow)).toHaveLength(2))
			const placed = (id: typeof left) => {
				const page = browser.contentsOf(id)!.id
				const cmd = memory.commands.findLast((c) => c.op === "bounds" && c.id === page)
				if (cmd?.op !== "bounds") throw new Error("The page was never placed")
				return cmd.rect
			}
			const before = [placed(left), placed(right)]
			browser.run({ _tag: "BeganTabDrag", id: third })
			const between = SplitDropTarget.cases.Insert.make({ index: 1, orientation: "Horizontal" })
			browser.run({ _tag: "HoverSplitDrop", target: between })
			const preview = () =>
				[...overlay.nodes.values()].find((n) => n.attrs.class?.startsWith("split-drop-preview"))
			yield* waitForPatch(() => expect(preview()?.attrs.class).toBe("split-drop-preview insert"))
			// The page carried is let into the new pane, over a split as over a lone page.
			const card = () => [...overlay.nodes.values()].find((n) => n.attrs.class === "split-drop-card")
			expect(card()?.attrs).toMatchObject({ left: preview()?.attrs.left, settle: "1" })
			// The live pages stand clear of the preview, and the shell's ring and shadows go with them.
			yield* waitForPatch(() => expect(panesIn(flow)).toHaveLength(3))
			// This overlay is as large as the window, where the shell's is the page's size: compare their shares.
			const [first, last] = [placed(left), placed(right)]
			const whole = last.x + last.width - first.x
			const cleared = last.x - (first.x + first.width)
			expect(cleared).toBeGreaterThan(before[1]!.x - (before[0]!.x + before[0]!.width))
			expect(first.width / whole).toBeCloseTo(Number(preview()?.attrs.left) / 1440, 1)
			expect(cleared / whole).toBeCloseTo(Number(preview()?.attrs.width) / 1440, 1)
			browser.run({ _tag: "HoverSplitDrop", target: SplitDropTarget.cases.Replace.make({ index: 0 }) })
			yield* waitForPatch(() => expect(preview()?.attrs.class).toBe("split-drop-preview replace"))
			// It stays on the pointer over a pane it would take the place of, small enough to see which.
			yield* waitForPatch(() => expect(card()?.attrs.settle).toBeUndefined())
			expect(Number(card()?.attrs.width)).toBeLessThan(300)
			yield* waitForPatch(() => expect(panesIn(flow)).toHaveLength(2))
			expect([placed(left), placed(right)]).toEqual(before)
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

it.each([
	{ edge: "right", x: 1000, hold: false },
	{ edge: "left", x: 65, hold: false },
	{ edge: "right", x: 920, hold: true },
])("opens a Chromium split on the first move to the $edge edge (hold $hold)", ({ x, hold }) =>
	runeFlow(
		({ browser, shell, overlay, memory }) =>
			Effect.gen(function* () {
				const dragged = browser.openTab("https://notes.example/", true, "Today")
				const shown = browser.openTab("https://guide.example/", true, "Today")
				const button = yield* waitForPatch(() => {
					const tab = [...shell.nodes.values()].find((n) => n.attrs.label === "notes.example")
					if (!tab?.attrs.dragSource) throw new Error("Missing draggable notes tab")
					return tab
				})
				const id = Number(button.attrs.dragSource)
				const panes = [...shell.nodes.values()].find((n) => n.attrs.class === "split-panes")!
				expect(panes.attrs.dropInset).toBe("8")
				const point = {
					id: panes.id,
					value: "split-panes",
					x,
					y: 300,
					rect: [260, 8, 1000, 600],
				} as const
				shell.input({ kind: "click", id: button.id })
				shell.input({ kind: "dragstart", id })
				shell.input({ kind: "dragover", ...point })
				if (hold) {
					// No second move to wake up the preview after the drag starts.
					yield* waitForPatch(() => {
						expect([...overlay.nodes.values()].some((n) => n.text === "Split right")).toBe(true)
						const panel = memory.commands.find((c) => c.op === "ui" && c.query.view === "overlay")
						const stack = memory.commands.findLast((c) => c.op === "stack")
						expect(stack?.op === "stack" && stack.pages.slice(-2)).toEqual([
							browser.contentsOf(shown)!.id,
							panel!.id,
						])
					})
				}
				shell.input({ kind: "drop", ...point })
				shell.input({ kind: "dragend", id })
				yield* waitForPatch(() => {
					expect(browser.state().splits[0]?.tabs).toEqual(
						x < 500 ? [dragged, shown] : [shown, dragged],
					)
					expect(browser.state().overlay).toBeNull()
				})
			}),
		{ engines: ["Chromium"] },
	),
)
