import { waitFor } from "./wait-for.ts"
import {
	type BrowserState,
	LITTLE_ARC_TOOLBAR_HEIGHT,
	LITTLE_MOVE_MENU_HEADER,
	LITTLE_MOVE_MENU_ROW,
	LITTLE_MOVE_MENU_WIDTH,
	PEEK_HEADER_HEIGHT,
	ProfileId,
	PromptId,
} from "@bark/protocol"
import { expect, it } from "vitest"
import { testBrowser } from "../test-shell.ts"
import { documentFixture, littleState } from "./fixture.ts"
import type { Patch } from "./Host.ts"

type Item = Patch["put"][number]

function projected(patches: readonly string[]) {
	const items = new Map<number, Item>()
	for (const line of patches) {
		// SAFETY: the fixture records the patches this host serialized for the native process.
		const patch = JSON.parse(line) as Patch
		for (const id of patch.drop) items.delete(id)
		for (const item of patch.put) items.set(item.id, item)
	}
	return items
}

/** A Little Arc's popup has no overlay around it, so its root gives its card the theme's colours, and no fill. */
const expectThemedRoot = (patches: readonly string[]) => {
	const root = [...projected(patches).values()].find((item) => item.tag === "root")!.attrs
	expect(root).toMatchObject({ class: "overlay", scheme: "light" })
	for (const role of ["sheet", "sheet-end", "ink-text", "tile-hover"]) expect(root[role]).toMatch(/^#/)
	expect(root.fill).toBeUndefined()
}

const peeking = (loading: boolean): BrowserState => ({
	...testBrowser,
	overlay: { _tag: "Peek" },
	peek: {
		url: "https://en.wikipedia.org/wiki/Bark_(botany)",
		title: "Bark (botany) - Wikipedia",
		loading,
		frame: { x: 150, y: 40, width: 700, height: 620 },
	},
})

it("draws Peek's card at its frame with the title and the address on one line", async () => {
	const { doc, patches, state } = documentFixture("view=overlay", peeking(false))
	try {
		await waitFor(() => expect(doc.find("peek-card")).toBeDefined())
		const drawn = (name: string) => projected(patches).get(doc.find(name)!)!.attrs
		const childrenOf = (id: number) => {
			const items = projected(patches)
			return (items.get(id)?.children ?? []).map((child) => items.get(child)!)
		}
		const cardId = doc.find("peek-card")!
		expect(drawn("peek-card")).toMatchObject({ left: "150", top: "40", width: "700", height: "620" })
		// `.peek-card`: 12, where the palette's own sheets are rounder.
		expect(drawn("peek-card")).toMatchObject({ radius: "12", fill: "ink-palette", shadow: "palette" })
		const header = childrenOf(cardId)[0]!
		const heading = childrenOf(header.id)[0]!
		const title = () => childrenOf(heading.id)[0]!
		const address = childrenOf(heading.id)[1]!
		// The shell lays the page under a header this tall, so the header is exactly that.
		expect(header.attrs).toMatchObject({
			height: String(PEEK_HEADER_HEIGHT),
			"padding-left": "14",
		})
		expect(heading.attrs).toMatchObject({ axis: "row", gap: "8", clip: "1" })
		// The title is what gives way: the address says whose page it is and stays whole.
		expect(title().attrs).toMatchObject({ weight: "600", shrink: "1", clip: "1" })
		expect(title().attrs.opacity).toBeUndefined()
		expect(address.attrs).toMatchObject({ color: "ink-muted" })
		expect(address.attrs.shrink).toBeUndefined()
		// Under the pointer the field gives way to the theme's hover fill; nothing is laid over it.
		expect(drawn("peek-open")).toMatchObject({ height: "28", fill: "ink-field", hoverFill: "ink-hover" })
		expect(drawn("peek-open").hover).toBeUndefined()

		state(peeking(true))
		await waitFor(() => expect(title().attrs.opacity).toBe("0.6"))
	} finally {
		doc.dispose()
	}
})

it("lays a Little Arc's toolbar out as the web's and frames the page under it", async () => {
	const { doc, patches } = documentFixture("view=little&id=first", littleState)
	try {
		await waitFor(() => expect(doc.find("little-arc-open")).toBeDefined())
		const drawn = (name: string) => projected(patches).get(doc.find(name)!)!.attrs
		expect(drawn("little-arc-toolbar")).toMatchObject({
			height: String(LITTLE_ARC_TOOLBAR_HEIGHT),
			gap: "2",
			"padding-left": "4",
			"padding-right": "8",
			drag: "drag",
		})
		// `.little-arc::after`: the page's shadow, 8 in from the window's sides under the toolbar.
		expect(drawn("little-arc").after).toBe(`8 ${LITTLE_ARC_TOOLBAR_HEIGHT} 8 8 - - 8 - - - page`)
		// The site reads from the left, beside the buttons: only what the toolbar says is centred.
		expect(drawn("little-arc-page")).toMatchObject({ axis: "row", gap: "8" })
		expect(drawn("little-arc-page").justify).toBeUndefined()
		expect(drawn("little-arc-address")).toMatchObject({ color: "ink-muted" })
		expect(drawn("little-arc-address").size).toBeUndefined()
		expect(drawn("little-arc-open")).toMatchObject({
			height: "28",
			"margin-left": "4",
			"padding-left": "10",
			"padding-right": "4",
			weight: "600",
			ring: "ink-line",
			hoverFill: "ink-hover",
			pressFill: "ink-pressed",
		})
		const keys = projected(patches).get(doc.find("little-arc-keys")!)!
		expect(projected(patches).get(keys.children[0]!)?.attrs).toMatchObject({
			fill: "ink-palette",
			height: "20",
		})
	} finally {
		doc.dispose()
	}
})

it.each([
	{ platform: "darwin", windowButtons: "Windows", space: false },
	{ platform: "linux", windowButtons: "System", space: true },
] as const)(
	"reserves system button space independently of $platform",
	async ({ platform, windowButtons, space }) => {
		const { doc } = documentFixture("view=little&id=first", { ...littleState, platform, windowButtons })
		try {
			await waitFor(() => expect(doc.find("little-arc-open")).toBeDefined())
			expect(doc.find("traffic-lights") !== undefined).toBe(space)
		} finally {
			doc.dispose()
		}
	},
)

it("draws a Little Arc's Open in menu as Arc's card: 46 tall rows with a 26 tile, its own profile first", async () => {
	const work = { ...testBrowser.profiles[0]!, id: ProfileId.make("work"), name: "Work" }
	const state: BrowserState = {
		...littleState,
		profiles: [...testBrowser.profiles, work],
		littleArcs: littleState.littleArcs.map((little) => ({ ...little, move: { search: "" } })),
	}
	const { doc, patches } = documentFixture("view=little-menu&id=first", state)
	try {
		doc.resize({
			width: LITTLE_MOVE_MENU_WIDTH,
			height: LITTLE_MOVE_MENU_HEADER + 2 * LITTLE_MOVE_MENU_ROW,
		})
		await waitFor(() => expect(doc.find("little-move-row")).toBeDefined())
		const drawn = (name: string) => projected(patches).get(doc.find(name)!)!.attrs
		expect(drawn("little-move")).toMatchObject({
			material: "glass",
			width: String(LITTLE_MOVE_MENU_WIDTH),
			radius: "12",
		})
		expect(drawn("little-move-search")).toMatchObject({ height: String(LITTLE_MOVE_MENU_HEADER) })
		expect(drawn("little-move-row")).toMatchObject({
			height: String(LITTLE_MOVE_MENU_ROW),
			"padding-left": "10",
		})
		expect(drawn("little-move-tile")).toMatchObject({ width: "26", height: "26", radius: "6" })
		// The Little Arc's own profile is the first row, the one Enter picks.
		expect(drawn("little-move-row").fill).toBe("tile-hover")
		expectThemedRoot(patches)
	} finally {
		doc.dispose()
	}
})

it("draws a Little Arc's permission prompt as the main window's card, centred at the top of its view (laid under the toolbar) with no arrow", async () => {
	const prompt = {
		id: PromptId.make("p1"),
		origin: "https://signin.aws.amazon.com",
		embedder: null,
		permissions: ["LocalNetwork" as const],
		link: null,
	}
	const state: BrowserState = {
		...littleState,
		littleArcs: littleState.littleArcs.map((little) =>
			little.id === "first" ? { ...little, prompt } : little,
		),
	}
	const { doc, patches } = documentFixture("view=little-prompt&id=first", state)
	try {
		doc.resize({ width: 960, height: 700 })
		await waitFor(() => expect(doc.find("prompt-popover")).toBeDefined())
		const drawn = (name: string) => projected(patches).get(doc.find(name)!)!.attrs
		expect(drawn("prompt-layer")).toMatchObject({ width: "100%", height: "100%" })
		expectThemedRoot(patches)
		expect(drawn("prompt-popover")).toMatchObject({
			width: "320",
			left: String((960 - 320) / 2),
			top: "8",
		})
		// Nothing in a Little Arc is what it asks about, so no arrow points at anything.
		const arrow = doc.find("site-arrow")
		const item = arrow === undefined ? undefined : projected(patches).get(arrow)
		expect(item !== undefined && item.attrs.hidden === undefined).toBe(false)
		expect(doc.find("Allow")).toBeDefined()
	} finally {
		doc.dispose()
	}
})
