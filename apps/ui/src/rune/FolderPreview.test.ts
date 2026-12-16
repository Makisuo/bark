import { expect, it } from "vitest"
import { Effect } from "effect"
import { PREVIEW } from "../folder-preview.ts"
import { runeFlow, waitForPatch } from "./flow.ts"

/** Whether some node of the surface has every one of the classes. */
const hasClasses = (
	nodes: ReadonlyMap<number, { readonly attrs: { readonly class?: string } }>,
	...names: ReadonlyArray<string>
) =>
	[...nodes.values()].some((n) => {
		const classes = n.attrs.class?.split(" ") ?? []
		return names.every((name) => classes.includes(name))
	})

it("previews a collapsed folder after a rest on its header, searches it, and opens a row", () =>
	runeFlow((flow) =>
		Effect.gen(function* () {
			const { browser, shell, overlay, capture, action } = flow
			const urls = ["https://news.example/", "https://mail.example/", "https://docs.example/"]
			const ids = urls.map((url) => browser.openTab(url, true, "Today"))
			action("NewFolder")
			yield* waitForPatch(() => expect(browser.state().folders).toHaveLength(1))
			const folder = browser.state().folders[0]!.id
			browser.run({ _tag: "RenameFolder", id: folder, name: "Reading" })
			ids.forEach((id, index) => browser.run({ _tag: "MovePinnedTab", id, folder, index }))
			// Mail is shown last of them, so it heads the preview.
			browser.run({ _tag: "SelectTab", id: ids[1]! })
			yield* Effect.sleep("20 millis")
			browser.openTab("https://elsewhere.example/", true, "Today")
			browser.run({ _tag: "ToggleFolderCollapsed", id: folder })
			const header = yield* waitForPatch(() => {
				const found = [...shell.nodes.values()].find((n) =>
					n.attrs.class?.split(" ").includes("pinned-folder-header"),
				)
				if (!found) throw new Error("Missing folder header")
				// The sidebar's own state, which decides whether a rest previews, has it collapsed too.
				expect(hasClasses(shell.nodes, "pinned-folder", "collapsed")).toBe(true)
				return found.id
			})
			capture("preview-0-collapsed")
			// The native host sends the header's place with the pointer's arrival, as it does for an anchor.
			expect(shell.nodes.get(header)?.attrs.anchor).toBe("1")
			expect(shell.input({ id: header, kind: "mouseenter", rect: [8, 127, 244, 36] })).toBe(true)
			yield* Effect.sleep(`${PREVIEW.hoverMs + 100} millis`)
			yield* waitForPatch(() => expect(browser.state().overlay?._tag).toBe("FolderPreview"))
			const rows = () =>
				[...overlay.nodes.values()].filter((n) => n.attrs.class?.split(" ").includes("fp-row"))
			yield* waitForPatch(() => {
				expect(rows()).toHaveLength(3)
				// The card sits 4 right of the sidebar, 240 wide.
				const card = [...overlay.nodes.values()].find((n) =>
					n.attrs.class?.startsWith("folder-preview"),
				)
				expect(card?.attrs.left).toBe(String(browser.state().sidebarWidth + PREVIEW.gap))
				expect(card?.attrs.width).toBe(String(PREVIEW.width))
				// Centred on the header: its middle is at 145, and the card is 188 tall.
				expect(card?.attrs.top).toBe(String(145 - 188 / 2))
			})
			capture("preview-1-open")
			yield* flow.fill("Search Reading", "zzz")
			yield* waitForPatch(() => expect(rows()).toHaveLength(0))
			capture("preview-2-no-match")
			yield* flow.fill("Search Reading", "docs")
			yield* waitForPatch(() => expect(rows()).toHaveLength(1))
			capture("preview-3-search")
			yield* flow.press("Search Reading", "Enter")
			yield* waitForPatch(() => {
				expect(browser.state().activeTabId).toBe(ids[2])
				expect(browser.state().overlay).toBeNull()
			})
			capture("preview-4-opened")
		}),
	))

it("lets presses on the header through the overlay, so a folder is dragged from under its preview", () =>
	runeFlow((flow) =>
		Effect.gen(function* () {
			const { browser, shell, overlay, action } = flow
			const ids = ["https://news.example/", "https://mail.example/"].map((url) =>
				browser.openTab(url, true, "Today"),
			)
			action("NewFolder")
			yield* waitForPatch(() => expect(browser.state().folders).toHaveLength(1))
			const folder = browser.state().folders[0]!.id
			browser.run({ _tag: "RenameFolder", id: folder, name: "Reading" })
			ids.forEach((id, index) => browser.run({ _tag: "MovePinnedTab", id, folder, index }))
			browser.openTab("https://elsewhere.example/", true, "Today")
			browser.run({ _tag: "ToggleFolderCollapsed", id: folder })
			const header = yield* waitForPatch(() => {
				const found = [...shell.nodes.values()].find((n) =>
					n.attrs.class?.split(" ").includes("pinned-folder-header"),
				)
				if (!found) throw new Error("Missing folder header")
				// The sidebar's own state, which decides whether a rest previews, has it collapsed too.
				expect(hasClasses(shell.nodes, "pinned-folder", "collapsed")).toBe(true)
				return found.id
			})
			const rect = [8, 127, 244, 36] as const
			expect(shell.input({ id: header, kind: "mouseenter", rect: [...rect] })).toBe(true)
			yield* Effect.sleep(`${PREVIEW.hoverMs + 100} millis`)
			yield* waitForPatch(() => expect(browser.state().overlay?._tag).toBe("FolderPreview"))
			// The overlay takes the pointer, but for the header's own rectangle, which stays the sidebar's.
			yield* waitForPatch(() => {
				const last = overlay.controls.filter((line) => line.includes('"hitTest"')).at(-1)
				expect(last === undefined ? undefined : JSON.parse(last)).toMatchObject({
					data: "capture",
					hole: [...rect],
				})
			})
			// So a press and drag there is the header's: the folder's drag starts, and the card goes.
			expect(shell.input({ id: header, kind: "dragstart" })).toBe(true)
			yield* waitForPatch(() => expect(browser.state().overlay).toBeNull())
			expect(shell.input({ id: header, kind: "dragend" })).toBe(true)
			yield* waitForPatch(() => {
				const last = overlay.controls.filter((line) => line.includes('"hitTest"')).at(-1)
				expect(last === undefined ? undefined : JSON.parse(last)).toMatchObject({ data: "pass" })
			})
		}),
	))
