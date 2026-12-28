import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { waitFor } from "./wait-for.ts"
import { expect, it } from "vitest"
import { testBrowser } from "../test-shell.ts"
import type { Patch } from "./Host.ts"
import { settingsFrame } from "../design/Settings.ts"
import { documentFixture } from "./fixture.ts"

type Item = Patch["put"][number]
type Section = "General" | "Appearance" | "Profiles"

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
	const tagged = (tag: string) => all.filter((item) => item.tag === tag)
	return { named, tagged }
}

const settings = (section: Section, extra: Partial<typeof testBrowser> = {}) =>
	documentFixture("view=overlay", { ...testBrowser, ...extra, overlay: { _tag: "Settings", section } })

it("sizes the sheet as its media queries do", () => {
	expect(settingsFrame(1000, 700)).toEqual({
		width: 884,
		height: 652,
		gutter: 30,
		header: 72,
		compact: false,
		nav: 204,
		content: 620,
	})
	// A narrow, short window: 12 around the sheet, a lower header, and icons alone in the navigation.
	expect(settingsFrame(640, 480)).toEqual({
		width: 616,
		height: 456,
		gutter: 18,
		header: 56,
		compact: true,
		nav: 68,
		content: 512,
	})
})

it("puts the navigation's indicator behind the chosen section", async () => {
	const { doc, patches } = settings("General")
	try {
		await waitFor(() => expect(doc.find("ts-tabBar-indicator")).toBeDefined())
		const indicator = () => projected(patches).named("ts-tabBar-indicator")[0]?.attrs
		expect(indicator()).toMatchObject({ shift: "0 0" })
		doc.input({ kind: "click", id: doc.find("Profiles")! })
		// Two rows of 40 down, with the 2 between each.
		await waitFor(() => expect(indicator()).toMatchObject({ shift: "0 84" }))
	} finally {
		doc.dispose()
	}
})

it.each([
	[1440, 900],
	[640, 720],
] as const)("binds the Settings player at %i × %i", async (width, height) => {
	const { doc, patches, commands, state } = settings("General", { searchSuggestions: "Off" })
	try {
		doc.resize({ width, height })
		// Record exactly what the document sends, for the offscreen host to replay.
		const replay: string[] = []
		let from = 0
		function record(seconds: number) {
			if (seconds) replay.push("at " + seconds)
			replay.push(...patches.slice(from))
			from = patches.length
		}
		const part = (name: string) => projected(patches).named(name)
		await waitFor(() => expect(part("ts-toggle-knob").length).toBeGreaterThan(0))
		const bar = part("ts-tabBar")[0]!
		const indicator = () => part("ts-tabBar-indicator")[0]!
		expect(indicator().attrs).toMatchObject({
			settingsPlayer: "indicator",
			settingsOwner: String(bar.id),
		})
		const rows = part("ts-tabBar-tab")
		expect(part("ts-tabBar-tile")).toHaveLength(rows.length)
		for (const tile of part("ts-tabBar-tile")) {
			const row = rows.find((item) => item.children.includes(tile.id))!
			expect(tile.attrs).toMatchObject({ settingsPlayer: "tile", settingsOwner: String(row.id) })
		}
		const track = () => part("ts-toggle").find((item) => item.attrs.label === "Show search suggestions")!
		expect(track().attrs).toMatchObject({ settingsPlayer: "switch", aria: "unchecked" })
		const knob = part("ts-toggle-knob").find((item) => track().children.includes(item.id))!
		expect(knob.attrs).toMatchObject({ settingsPlayer: "knob", settingsOwner: String(track().id) })
		record(0)
		doc.input({ kind: "click", id: track().id })
		await waitFor(() => expect(commands).toContainEqual({ _tag: "SetSearchSuggestions", mode: "On" }))
		state({ ...testBrowser, searchSuggestions: "On", overlay: { _tag: "Settings", section: "General" } })
		await waitFor(() => expect(track().attrs.aria).toBe("checked"))
		expect(track().children).toContain(knob.id)
		record(0.4)
		const select = async (label: Section, seconds: number) => {
			doc.input({ kind: "click", id: doc.find(label)! })
			await waitFor(() =>
				expect(part("ts-tabBar-tab").find((row) => row.attrs.aria === "selected")?.attrs.label).toBe(
					label,
				),
			)
			expect(indicator().attrs.settingsOwner).toBe(String(bar.id))
			record(seconds)
		}
		await select("Profiles", 1.1)
		expect(part("ts-toggle-knob").find((node) => node.id === knob.id)).toBeUndefined()
		await select("General", 1.95)
		expect(track().attrs.aria).toBe("checked")
		await select("Appearance", 2.55)
		const dir = process.env.BARK_SETTINGS_REPLAY
		if (dir) {
			mkdirSync(dir, { recursive: true })
			writeFileSync(join(dir, width + "x" + height + ".patch"), replay.join("\n") + "\n")
		}
	} finally {
		doc.dispose()
	}
})

it("hands the host each part's CSS radius, which draws the squircle and leaves circles round", async () => {
	const { doc, patches } = settings("General")
	try {
		await waitFor(() => expect(doc.find("ts-frame")).toBeDefined())
		const { named } = projected(patches)
		// `border-radius: 15px` under `corner-shape: squircle`: the host scales it, as for every surface
		// (`Corner::of` in `paint.rs`), so a recipe that scaled it too would draw it twice as tight.
		expect(named("ts-frame")[0]?.attrs).toMatchObject({ radius: "15" })
		expect(named("ts-frame")[0]?.attrs.corners).toBeUndefined()
		// A pill is `corner-shape: round`: half its height, which is how the host knows it for one.
		expect(named("ts-toggle")[0]?.attrs).toMatchObject({ height: "21", radius: "10.5" })
	} finally {
		doc.dispose()
	}
})

it("shows a shut select as its chosen option, and its list with the keyboard on that option", async () => {
	const { doc, patches, controls } = settings("General")
	try {
		await waitFor(() => expect(doc.find("ts-select")).toBeDefined())
		const select = () => projected(patches).named("ts-select")[0]!
		const options = () => projected(patches).tagged("option")
		expect(select().attrs).toMatchObject({ select: "12 20 6", chosen: "Google", height: "30" })
		// Every label sizes the face, so choosing another does not move the row.
		expect(select().attrs.sizer?.split("\n")).toContain("DuckDuckGo")
		expect(select().attrs).not.toHaveProperty("expanded")
		const shown = options().filter((option) => option.attrs.hidden === undefined)
		expect(shown.map((option) => option.attrs.value)).toEqual(["Google"])

		doc.input({ kind: "click", id: shown[0]!.id })
		await waitFor(() => expect(select().attrs.expanded).toBe("1"))
		expect(options().every((option) => option.attrs.hidden === undefined)).toBe(true)
		expect(options().map((option) => option.attrs.check)).toEqual([
			"1",
			"0",
			"0",
			"0",
			"0",
			"0",
			"0",
			"0",
		])
		const asked = `"action":"focus","data":"${shown[0]!.id}"`
		expect(controls.findLast((line) => line.includes('"focus"'))).toContain(asked)

		doc.input({ kind: "keydown", id: shown[0]!.id, value: "Escape" })
		await waitFor(() => expect(select().attrs).not.toHaveProperty("expanded"))
	} finally {
		doc.dispose()
	}
})

it("draws a range as Chromium's: an 8 point track 140 long under a 16 point thumb", async () => {
	const { doc, patches } = settings("Appearance")
	try {
		await waitFor(() => expect(doc.find("ts-slider")).toBeDefined())
		const { named, tagged } = projected(patches)
		const range = tagged("input").find((item) => item.attrs.slider !== undefined)
		expect(range?.attrs).toMatchObject({ width: "140", height: "16", slider: "8 16" })
		expect(range?.attrs).not.toHaveProperty("opacity")
		// `min-width: 5ch`, so the track does not move as the figure changes.
		expect(named("ts-slider-value")[0]?.attrs).toMatchObject({ minWidth: "40.5" })
	} finally {
		doc.dispose()
	}
})

it("keeps a theme's column as wide as the others whatever its name is", async () => {
	const { doc, patches } = settings("Appearance")
	try {
		await waitFor(() => expect(doc.find("ts-grid")).toBeDefined())
		const { named } = projected(patches)
		expect(named("ts-grid")[0]?.attrs).toMatchObject({ gap: "14" })
		for (const name of ["ts-item", "ts-item-control", "ts-item-title"])
			expect(named(name).find((each) => each.attrs.shrink === "1")?.attrs, name).toMatchObject({
				shrink: "1",
			})
		expect(named("ts-item-themeSwatch")[0]?.attrs).toMatchObject({ hoverScale: "1.03" })
	} finally {
		doc.dispose()
	}
})

it("opens a profile's menu where its button is", async () => {
	const { doc, patches, commands } = settings("Profiles")
	try {
		await waitFor(() => expect(doc.find("More for Personal")).toBeDefined())
		// The native side reports where an `anchor` is with its click.
		expect(
			projected(patches)
				.named("ts-button")
				.find((each) => each.attrs.label === "More for Personal")?.attrs,
		).toMatchObject({ anchor: "1" })
		doc.input({ kind: "click", id: doc.find("More for Personal")!, rect: [865, 232, 30, 30] })
		await waitFor(() => expect(commands).toContainEqual(expect.objectContaining({ x: 880, y: 247 })))
		expect(commands.at(-1)).toMatchObject({ _tag: "ShowProfileMenu" })
	} finally {
		doc.dispose()
	}
})

it("names what its parts do under the pointer as their `:hover` rules do", async () => {
	const { doc, patches } = settings("General")
	try {
		await waitFor(() => expect(doc.find("ts-frame")).toBeDefined())
		const { named, tagged } = projected(patches)
		// `background: var(--key)` takes the place of the control's own fill, where a wash over it
		// would light a dark sheet's button, whose two fills are the same.
		const buttons = named("ts-button")
		const open = buttons.find(
			(item) =>
				item.attrs.disabled === undefined && item.attrs.fill === "ink-palette+#ffffff@0.2|#ffffff1a",
		)?.attrs
		expect(open).toMatchObject({
			fill: "ink-palette+#ffffff@0.2|#ffffff1a",
			hoverFill: "ink-key",
			pressScale: "0.96",
		})
		expect(open?.hover).toBeUndefined()
		const shut = buttons.find((item) => item.attrs.disabled !== undefined)?.attrs
		expect(shut).toMatchObject({ opacity: "0.46" })
		expect([shut?.hoverFill, shut?.pressScale]).toEqual([undefined, undefined])
		expect(tagged("select")[0]?.attrs).toMatchObject({ hoverFill: "ink-key" })
		// The row says where the pointer is. The host raises its tile (`settings_player.rs`).
		const rows = named("ts-tabBar-tab")
		expect(rows.every((row) => row.attrs.hot === "1")).toBe(true)
		// `.settings-segment:hover .settings-window`: a ring 2 wide outside the picture not chosen.
		const chosen = new Set(
			named("ts-choiceGroup-choice")
				.filter((choice) => choice.attrs.selected !== undefined || choice.attrs.color === "ink-text")
				.flatMap((choice) => choice.children),
		)
		for (const picture of named("ts-choiceGroup-windowPreview"))
			expect(picture.attrs.groupBox).toBe(
				chosen.has(picture.id) ? undefined : "-2 -2 -2 -2 - - 11 #00000000 2 ink-line",
			)
	} finally {
		doc.dispose()
	}
})

it("scrolls under the system's scroll bar and breaks what a row says as `text-wrap: pretty` does", async () => {
	const { doc, patches } = settings("General")
	try {
		await waitFor(() => expect(doc.find("ts-frame")).toBeDefined())
		const { named, tagged } = projected(patches)
		const scrolls = named("ts-scroll")
		expect(scrolls.length).toBeGreaterThanOrEqual(2)
		for (const each of scrolls) expect(each.attrs).toMatchObject({ scroll: "1", scrollBar: "1" })
		// The nav scroll has the theme at 0.4, under its noise in 120px tiles.
		expect(scrolls[0]?.attrs).toMatchObject({ backdrop: "0.4", grainTile: "120" })
		const said = (name: string) => {
			const lines = new Set(named(name).flatMap((part) => part.children))
			return tagged("text").filter((text) => lines.has(text.id))
		}
		expect(said("ts-property-description").length).toBeGreaterThan(0)
		// A word, not a number: the layout gives the text its room.
		for (const text of said("ts-property-description"))
			expect(text.attrs).toMatchObject({ wrap: "1", pretty: "wrap" })
		for (const text of said("ts-property-label")) expect(text.attrs.pretty).toBeUndefined()
	} finally {
		doc.dispose()
	}
})

it("puts a profile's name back on Escape, and closes the sheet on the next one", async () => {
	const { doc, patches, commands } = settings("Profiles")
	try {
		await waitFor(() => expect(doc.find("Name of Personal")).toBeDefined())
		const field = doc.find("Name of Personal")!
		const shown = () =>
			projected(patches)
				.named("ts-textField-input")
				.find((each) => each.attrs.label === "Name of Personal")?.attrs.value
		const name = shown()
		doc.input({ id: field, kind: "input", value: "Renamed" })
		await waitFor(() => expect(shown()).toBe("Renamed"))
		// The key reaches the field and then the document, as it bubbles in a page.
		doc.input({ id: field, kind: "keydown", value: "Escape" })
		await waitFor(() => expect(shown()).toBe(name))
		expect(commands).toEqual([])
		doc.input({ id: field, kind: "input", value: "Renamed" })
		doc.input({ id: field, kind: "keydown", value: "Enter" })
		await waitFor(() =>
			expect(commands).toContainEqual(
				expect.objectContaining({ _tag: "RenameProfile", name: "Renamed" }),
			),
		)
		expect(commands).toHaveLength(1)
		doc.input({ id: field, kind: "keydown", value: "Escape" })
		await waitFor(() => expect(commands.at(-1)).toMatchObject({ _tag: "CloseOverlay" }))
	} finally {
		doc.dispose()
	}
})
