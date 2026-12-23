import { waitFor } from "./wait-for.ts"
import { type BrowserState, type Download, DownloadId, type Theme, ThemeId } from "@bark/protocol"
import { expect, it } from "vitest"
import { testBrowser } from "../test-shell.ts"
import {
	blurredDisc,
	downloadsBox,
	editorBox,
	pickerBox,
	shaderBox,
	tileColumns,
	waveWidth,
} from "./Cards.ts"
import type { Patch } from "./Host.ts"
import { documentFixture } from "./fixture.ts"

type Item = Patch["put"][number]

/** What the native process holds after these patches. */
function projected(patches: readonly string[]) {
	const items = new Map<number, Item>()
	for (const line of patches) {
		// SAFETY: the fixture records the patches this host serialized for the native process.
		const patch = JSON.parse(line) as Patch
		for (const id of patch.drop) items.delete(id)
		for (const item of patch.put) items.set(item.id, item)
	}
	const all = [...items.values()]
	const named = (name: string) =>
		all.filter(
			(item) =>
				item.attrs.part === name ||
				[item.attrs.class, item.attrs.states].join(" ").split(" ").includes(name),
		)
	const inside = (item: Item | undefined) => item?.children.map((id) => items.get(id)) ?? []
	return { named, inside }
}

// The fixture's window.
const WINDOW = { width: 1440, height: 900 }

const download = (id: string, state: Download["state"], receivedBytes: number, totalBytes: number) => ({
	id: DownloadId.make(id),
	name: id + ".zip",
	url: "https://example.org/" + id + ".zip",
	state,
	receivedBytes,
	totalBytes,
	startedAt: 0,
})

it("hangs the theme editor by the page's foot and keeps it inside a short window", () => {
	// `.te-popover`: `left: calc(var(--page-left) + 14px)`, `bottom: 16px`, 292 wide.
	expect(editorBox(testBrowser, 900)).toEqual({ left: 274, top: 432, width: 292, height: 452 })
	// `max-height: calc(100vh - 32px)`.
	expect(editorBox(testBrowser, 300)).toMatchObject({ top: 16, height: 268 })
	expect(editorBox({ ...testBrowser, sidebarVisible: false }, 900).left).toBe(22)
	// The dials' row: 292 less the popover's and the row's padding, the gap and the 60 dial.
	expect(waveWidth()).toBe(184)
})

it("puts the profile editor above its anchor, below it for want of room, and inside the window", () => {
	const grids = [16, 24]
	const { height } = pickerBox({ x: 60, y: 600 }, grids, WINDOW)
	// Two and three rows of (268 - 24 - 14) / 8 cells 2 apart, the name's 40, a rule's 17, padding 24.
	expect(height).toBeCloseTo(24 + 40 + 5 * 28.75 + 3 * 2 + 17, 5)
	expect(pickerBox({ x: 60, y: 600 }, grids, WINDOW)).toMatchObject({ left: 60, top: 600 - 14 - height })
	expect(pickerBox({ x: 60, y: 40 }, grids, WINDOW)).toMatchObject({ below: true, top: 40 + 1 + 14 })
	// Neither side has the room: it stays above and comes down to the margin.
	expect(pickerBox({ x: 60, y: 120 }, grids, { width: 600, height: 300 })).toMatchObject({
		below: false,
		top: 14,
	})
	expect(pickerBox({ x: 500, y: 600 }, grids, { width: 600, height: 900 }).left).toBe(600 - 268)
})

it("puts the shader's panel beside the theme editor's popover, and over it with no room there", () => {
	const beside = shaderBox(testBrowser, { width: 1440, height: 900 })
	expect(beside).toEqual({ left: 274 + 292 + 10, top: 432, width: 520, height: 452 })
	// Narrower first, down to 300; then it comes back over the popover, whole.
	const narrower = shaderBox(testBrowser, { width: 1000, height: 900 })
	expect(narrower.left).toBe(576)
	expect(narrower.width).toBeLessThan(520)
	const over = shaderBox(testBrowser, { width: 700, height: 900 })
	expect(over.width).toBe(300)
	expect(over.left + over.width).toBe(700 - 8 - 8)
	expect(shaderBox(testBrowser, { width: 200, height: 900 }).left).toBeGreaterThanOrEqual(8)
})

it("sizes the downloads card as `.dl-card` does and its tiles as the grid's columns", () => {
	// `left: 8px; bottom: 46px; width: calc(var(--sidebar-width) - 16px)`.
	expect(downloadsBox(false, 200, 260, WINDOW)).toEqual({ left: 8, top: 654, width: 244, height: 200 })
	// `.dl-card.big`: `min(780px, 100vw - 24px)` by `min(620px, 100vh - 62px)`.
	expect(downloadsBox(true, 0, 260, WINDOW)).toEqual({ left: 8, top: 234, width: 780, height: 620 })
	expect(downloadsBox(true, 0, 260, { width: 600, height: 400 })).toMatchObject({ width: 576, height: 338 })
	// `repeat(auto-fill, minmax(164px, 1fr))` with a gap of 4 inside a padding of 10.
	expect(tileColumns(780)).toEqual({ columns: 4, width: 187 })
	expect(tileColumns(576)).toEqual({ columns: 3, width: (556 - 8) / 3 })
	expect(tileColumns(100).columns).toBe(1)
})

it("fades a blurred disc as a Gaussian spreads it", () => {
	// Whole in the middle of a disc much wider than the blur, half at its edge, gone well outside.
	expect(blurredDisc(200, 20, 0)).toBeCloseTo(1, 2)
	expect(blurredDisc(200, 20, 200)).toBeCloseTo(0.5, 1)
	expect(blurredDisc(200, 20, 300)).toBeLessThan(0.001)
	// A blur as wide as the disc takes the middle down too.
	expect(blurredDisc(56, 56, 0)).toBeLessThan(0.5)
})

it("draws the theme editor's handles, swatches and dials from the theme being edited", async () => {
	const custom: Theme = {
		id: ThemeId.make("mine"),
		name: "Mine",
		origin: "Custom",
		look: {
			_tag: "Fixed",
			backdrop: {
				colors: ["#f2a0c0", "#f6d28a", "#a0c8f2"],
				intensity: 0.8,
				grain: 0.6,
				scheme: "Light",
			},
		},
	}
	const { doc, patches } = documentFixture("view=overlay", {
		...testBrowser,
		themes: [...testBrowser.themes, custom],
		themeId: custom.id,
		profiles: testBrowser.profiles.map((profile) => ({ ...profile, themeId: custom.id })),
		overlay: { _tag: "ThemeEditor" },
	})
	try {
		await waitFor(() => expect(doc.find("te-popover")).toBeDefined())
		const { named, inside } = projected(patches)
		const box = editorBox(testBrowser, WINDOW.height)
		expect(named("te-popover")[0]?.attrs).toMatchObject({
			left: String(box.left),
			top: String(box.top),
			width: "292",
			height: "452",
			radius: "20",
		})
		// `.te-handle`: a white ring of 3 round a 22 dot of its colour; the primary's is 4 round 32.
		const handles = named("te-handle")
		expect(handles.map((handle) => handle.attrs.width)).toEqual(["40", "28", "28"])
		expect(handles[0]?.attrs).toMatchObject({ fill: "#ffffff", radius: "20" })
		expect(handles[0]?.attrs.after).toBe("4 4 4 4 - - 16 #f2a0c0")
		// The chosen theme's swatch wears a ring 2 clear of it; the others only their hairline.
		const swatches = named("te-swatch").filter((swatch) => !swatch.attrs.class?.includes("te-import"))
		const chosen = swatches.filter((swatch) => swatch.attrs.after?.includes("ink-text"))
		expect(chosen).toHaveLength(1)
		expect(chosen[0]?.attrs.after).toBe("-3.5 -3.5 -3.5 -3.5 - - 15.5 - 1.5 ink-text")
		expect(
			swatches.every((swatch) => swatch.attrs.flat === "1" && swatch.attrs.hoverScale === "1.12"),
		).toBe(true)
		// `.te-swatch::after`: the theme's grain at `grainOpacity`, 60 to a tile, over its mean colour.
		expect(chosen[0]?.attrs.noise).toMatch(/^0\.33\d* 60 #[0-9a-f]{6}$/)
		expect(named("te-import")[0]?.attrs).not.toHaveProperty("noise")
		// The wave and the dial are sliders the native side draws: intensity 0.8, grain 0.6.
		const wave = inside(named("te-wave")[0]).find((part) => part?.attrs.wave !== undefined)
		expect(wave?.attrs).toMatchObject({ wave: "184", width: "184", height: "52" })
		expect(named("te-dial")[0]?.attrs).toMatchObject({ dial: "light", width: "60", label: "Grain" })
		// `--knob-grain`: the knob wears the grain it sets, and never less than that of 0.4.
		expect(Number(named("te-dial")[0]?.attrs.knobGrain)).toBeCloseTo(0.6 * 0.55)
		expect(inside(named("te-dial")[0]).every((part) => part?.attrs.hidden === "1")).toBe(true)
		// The theme in each texture, in its own colours: the plain one is the gradient, the rest the shader's.
		const textures = named("te-texture").map((each) => each.attrs)
		expect(textures.map((each) => each.texture)).toEqual([
			undefined,
			"mesh",
			"silk",
			"aurora",
			"halo",
			"dither",
			"custom",
		])
		expect(new Set(textures.map((each) => each.fill)).size).toBe(1)
		expect(textures.filter((each) => each.after?.includes("ink-text"))).toHaveLength(1)
		// The blank page is lit by each colour through the blur its glow has on the web.
		const page = named("te-page-blank")[0]?.attrs
		expect(page?.lights?.split(";")).toHaveLength(3)
		expect(page?.lightsFall?.split(" ")).toHaveLength(18)
	} finally {
		doc.dispose()
	}
})

it("lays the downloads peek out as rows and grows it into tiles that fade in", async () => {
	const downloads = [download("a", "Progressing", 25, 100), download("b", "Progressing", 10, 0)]
	const anchor = { x: 10, y: 864, width: 28, height: 28 }
	const open = (expanded: boolean): BrowserState => ({
		...testBrowser,
		downloads,
		overlay: { _tag: "Downloads", anchor, expanded },
	})
	const { doc, patches, state } = documentFixture("view=overlay", open(false))
	try {
		await waitFor(() => expect(doc.find("dl-row")).toBeDefined())
		const peek = projected(patches)
		const card = peek.named("dl-card")[0]
		// As wide as the sidebar less 8 a side, 46 over the window's foot, and it glides to a new size.
		expect(card?.attrs).toMatchObject({
			material: "glass",
			left: "8",
			width: "244",
			radius: "16",
			resize: "320",
		})
		expect(Number(card?.attrs.top) + Number(card?.attrs.height)).toBe(WINDOW.height - 46)
		// Nothing fades the peek's parts out when the big view takes their place.
		const [body] = peek.inside(card)
		expect(body?.attrs).toMatchObject({ grow: "1", still: "1" })
		expect(peek.inside(body).map((part) => part?.attrs.still)).toEqual(["1", "1"])
		expect(peek.named("dl-row")[0]?.attrs).toMatchObject({ height: "56", radius: "12" })
		// A known share fills the bar and the ring; an unknown one slides and turns.
		const [known, unknown] = peek.named("dl-bar")
		expect(known?.attrs).toMatchObject({ progress: "25", height: "3" })
		expect(unknown?.attrs.waiting).toBe("1")
		const [ring, turning] = peek.named("dl-ring")
		expect(ring?.attrs).toMatchObject({ arc: "0.25", width: "22" })
		expect(ring?.attrs.spin).toBeUndefined()
		expect(turning?.attrs.spin).toBe("0.9")

		state(open(true))
		await waitFor(() => expect(doc.find("dl-tile")).toBeDefined())
		const big = projected(patches)
		const grown = big.named("dl-card")[0]
		expect(grown?.id).toBe(card?.id)
		expect(grown?.attrs).toMatchObject({ width: "780", height: "620", top: "234", resize: "320" })
		// `.dl-card.big > *`: `dl-content-in 260ms 80ms`, from 6 under its place.
		expect(big.inside(grown).map((part) => [part?.attrs.enter, part?.attrs.enterBy])).toEqual([
			["80", "6"],
			["80", "6"],
		])
		expect(big.named("dl-tile")[0]?.attrs.width).toBe("187")
		expect(big.named("dl-ring")[0]?.attrs).toMatchObject({ width: "40", height: "40" })
	} finally {
		doc.dispose()
	}
})

it("keeps the top of a finished download's picture in its row and shows it whole on a tile", async () => {
	const anchor = { x: 10, y: 864, width: 28, height: 28 }
	const open = (expanded: boolean): BrowserState => ({
		...testBrowser,
		downloads: [download("a", "Completed", 100, 100)],
		overlay: { _tag: "Downloads", anchor, expanded },
	})
	const { doc, patches, state } = documentFixture("view=overlay", open(false))
	const picture = () => {
		const { named, inside } = projected(patches)
		return inside(named("dl-thumb")[0])?.find((part) => part?.tag === "img")?.attrs
	}
	try {
		await waitFor(() => expect(doc.find("dl-row")).toBeDefined())
		// `object-fit: cover; object-position: top`, in the thumb's own 40 so it is read at that size.
		expect(picture()).toMatchObject({
			fit: "cover",
			fitAt: "top",
			width: "40",
			height: "40",
			radius: "7",
		})
		state(open(true))
		await waitFor(() => expect(doc.find("dl-tile")).toBeDefined())
		// `object-fit: contain`, 10 in from the well's edge.
		expect(picture()).toMatchObject({ left: "10", top: "10" })
		expect(picture()).not.toHaveProperty("fit")
		expect(picture()).not.toHaveProperty("fitAt")
	} finally {
		doc.dispose()
	}
})

it("marks the chosen profile icon and gives the name field the web's focus ring", async () => {
	const profile = testBrowser.profiles[0]!
	const { doc, patches } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "EditProfile", id: profile.id, anchor: { x: 60, y: 800, width: 16, height: 16 } },
	})
	try {
		await waitFor(() => expect(doc.find("icon-picker")).toBeDefined())
		const { named, inside } = projected(patches)
		const picker = named("icon-picker")[0]!
		expect(picker.attrs).toMatchObject({ material: "glass", left: "60", width: "268", radius: "16" })
		// `.icon-choice.chosen`: an accent wash inside a 1.5 ring of the focus colour.
		const grids = inside(picker).filter((node) => node?.attrs.part === "ts-grid")
		const choices = grids.flatMap((grid) => inside(grid).map((item) => inside(item)[0]!))
		const chosen = choices.filter((choice) => choice.attrs.fill === "ink-accent@0.18")
		expect(chosen).toHaveLength(1)
		expect(chosen[0]?.attrs).toMatchObject({
			fill: "ink-accent@0.18",
			shadows: "0 0 0 1.5 focus inset",
			height: "28.75",
		})
		expect(choices.find((choice) => choice !== chosen[0])?.attrs).toMatchObject({
			hover: "tile-hover",
			pressScale: "0.9",
			focusRing: "2 -2 ink-text",
		})
		// `.profile-name-input:focus`: the well's fill inside `0 0 0 2px var(--focus)`.
		const nameInput = named("ts-textField-input").find((node) => node.attrs.label === "Profile Name")
		expect(nameInput?.attrs).toMatchObject({
			height: "30",
			autofocus: "1",
			focusFill: "well",
			focusShadows: "0 0 0 2 focus",
		})
	} finally {
		doc.dispose()
	}
})

it("tells a native field when it cannot be edited", async () => {
	const { doc, patches, state } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "Feedback", sending: false, failed: false },
	})
	try {
		await waitFor(() => expect(doc.find("Title")).toBeDefined())
		const fields = () => {
			const { named } = projected(patches)
			return [
				named("ts-textField-input").find((each) => each.attrs.label === "Title"),
				named("ts-textArea-input").find((each) => each.attrs.label === "Details"),
			]
		}
		const [title, details] = fields()
		expect([title?.attrs.readonly, details?.attrs.readonly]).toEqual([undefined, undefined])

		state({ ...testBrowser, overlay: { _tag: "Feedback", sending: true, failed: false } })
		await waitFor(() => expect(fields().map((field) => field?.attrs.readonly)).toEqual(["1", "1"]))
	} finally {
		doc.dispose()
	}
})

it("rings the feedback fields on focus and reddens a failed send", async () => {
	const { doc, patches, state } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "Feedback", sending: false, failed: false },
	})
	try {
		await waitFor(() => expect(doc.find("Title")).toBeDefined())
		const { named } = projected(patches)
		// 520 wide, or the window less 48, centred.
		expect(
			named("ts-sheet-panel").find((sheet) => sheet.attrs.label === "Send Feedback")?.attrs,
		).toMatchObject({
			width: "520",
			left: "460",
		})
		const title = named("ts-textField-input").find((each) => each.attrs.label === "Title")
		const details = named("ts-textArea-input").find((each) => each.attrs.label === "Details")
		// `.feedback-field:focus`: the accent's line inside a 3px halo of it.
		expect(title?.attrs).toMatchObject({
			height: "32.9",
			shadows: "0 0 0 1 ink-line inset",
			focusShadows: "0 0 0 1 ink-accent inset;0 0 0 3 ink-accent@0.18",
			autofocus: "1",
		})
		// Five lines of 13 at 1.4 and its padding, down to `min-height: 96px` in a short window.
		expect(details?.attrs).toMatchObject({
			height: String(5 * 13 * 1.4 + 16),
			minHeight: "96",
			shrink: "1",
		})
		expect(named("ts-toggle-box")[0]?.attrs).toMatchObject({ width: "14", height: "14", radius: "4" })

		state({ ...testBrowser, overlay: { _tag: "Feedback", sending: false, failed: true } })
		await waitFor(() =>
			expect(projected(patches).named("ts-banner")[0]?.attrs.color).toBe("#c4321f|#ff7a66"),
		)
	} finally {
		doc.dispose()
	}
})
