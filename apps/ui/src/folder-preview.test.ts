import { type Tab, TabId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { PREVIEW, previewBox, previewHeight, previewRows } from "./folder-preview.ts"

const tab = (id: string, title: string, url = `https://${id}.example/`, name: string | null = null): Tab => ({
	id: TabId.make(id),
	url,
	title,
	zone: "Pinned",
	folder: null,
	favicon: null,
	tint: null,
	color: null,
	loading: false,
	canGoBack: false,
	canGoForward: false,
	audible: false,
	muted: false,
	problem: null,
	waking: false,
	asleep: false,
	snapshot: null,
	certificateError: false,
	name,
	pin: null,
	away: false,
})

const anchor = (y: number) => ({ x: 8, y, width: 200, height: 32 })

describe("folder preview", () => {
	it("is 53 plus 45 a row tall, up to 320, with room for one line when nothing matches", () => {
		expect(previewHeight(0)).toBe(98)
		expect(previewHeight(1)).toBe(98)
		expect(previewHeight(3)).toBe(188)
		expect(previewHeight(5)).toBe(278)
		expect(previewHeight(6)).toBe(320)
		expect(previewHeight(40)).toBe(320)
	})

	it("sits 4 right of the sidebar, centred on the header and kept 18 inside the window", () => {
		// Centred: the header's middle is at 300, the card 188 tall.
		expect(previewBox(anchor(284), 260, 3, 800)).toEqual({ left: 264, top: 206, width: 240, height: 188 })
		// Near the top, it would start above the window: it stops 18 down.
		expect(previewBox(anchor(20), 260, 3, 800).top).toBe(PREVIEW.margin)
		// Near the foot, it stops 18 above it.
		expect(previewBox(anchor(760), 260, 3, 800).top).toBe(800 - PREVIEW.margin - 188)
	})

	it("lists the tabs the one last shown first, and filters by title or address without regard to case", () => {
		const tabs = [
			tab("a", "Alpha News"),
			tab("b", "Beta Docs", "https://docs.beta.dev/"),
			tab("c", "", "https://gamma.example/"),
			tab("d", "Delta", undefined, "My Delta"),
		]
		const order = ["c", "a", "d", "b", "gone"].map((id) => TabId.make(id))
		const ids = (query: string) => previewRows(tabs, order, query).map((each) => each.id)
		expect(ids("")).toEqual(["c", "a", "d", "b"])
		expect(ids("  ")).toEqual(["c", "a", "d", "b"])
		expect(ids("NEWS")).toEqual(["a"])
		expect(ids("docs.beta")).toEqual(["b"])
		expect(ids("gamma")).toEqual(["c"])
		// A renamed tab matches by its name and by its page's title.
		expect(ids("my delta")).toEqual(["d"])
		expect(ids("delta")).toEqual(["d"])
		expect(ids("nothing like it")).toEqual([])
	})
})
