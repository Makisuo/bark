import { waitFor } from "./wait-for.ts"
import { expect, it } from "vitest"
import { testBrowser } from "../test-shell.ts"
import type { Patch } from "./Host.ts"
import { settingsFrame } from "./Settings.ts"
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
	const named = (name: string) => all.filter((item) => item.attrs.class?.split(" ").includes(name))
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

it("slides the navigation's indicator to the chosen section over 230ms", async () => {
	const { doc, patches } = settings("General")
	try {
		await waitFor(() => expect(doc.find("settings-nav-indicator")).toBeDefined())
		const indicator = () => projected(patches).named("settings-nav-indicator")[0]?.attrs
		expect(indicator()).toMatchObject({ shift: "0 0", shiftMs: "230" })
		doc.input({ kind: "click", id: doc.find("Profiles")! })
		// Two rows of 40 down, with the 2 between each.
		await waitFor(() => expect(indicator()).toMatchObject({ shift: "0 84", shiftMs: "230" }))
	} finally {
		doc.dispose()
	}
})

it("hands the host each part's CSS radius, which draws the squircle and leaves circles round", async () => {
	const { doc, patches } = settings("General")
	try {
		await waitFor(() => expect(doc.find("settings-card")).toBeDefined())
		const { named } = projected(patches)
		// `border-radius: 15px` under `corner-shape: squircle`: the host scales it, as for every surface
		// (`Corner::of` in `paint.rs`), so a recipe that scaled it too would draw it twice as tight.
		expect(named("settings-card")[0]?.attrs).toMatchObject({ radius: "15" })
		expect(named("settings-card")[0]?.attrs.corners).toBeUndefined()
		// A pill is `corner-shape: round`: half its height, which is how the host knows it for one.
		expect(named("settings-switch")[0]?.attrs).toMatchObject({ height: "21", radius: "10.5" })
	} finally {
		doc.dispose()
	}
})

it("shows a shut select as its chosen option, and its list with the keyboard on that option", async () => {
	const { doc, patches, controls } = settings("General")
	try {
		await waitFor(() => expect(doc.find("settings-select")).toBeDefined())
		const select = () => projected(patches).named("settings-select")[0]!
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

it("locks auto-hide while docked and sends the full reveal delay after hiding", async () => {
	const prefs = { sidebarAutoHide: true, sidebarDelay: 350 }
	const { doc, patches, commands, state } = settings("General", prefs)
	try {
		const delay = () =>
			projected(patches)
				.tagged("input")
				.find((item) => item.attrs.label === "Reveal delay")
		await waitFor(() => expect(delay()?.attrs).toMatchObject({ range: "350", max: "500", disabled: "" }))
		doc.input({ kind: "input", id: delay()!.id, value: "500" })
		expect(commands).toHaveLength(0)
		state({
			...testBrowser,
			...prefs,
			sidebarVisible: false,
			overlay: { _tag: "Settings", section: "General" },
		})
		await waitFor(() => expect(delay()?.attrs).not.toHaveProperty("disabled"))
		doc.input({ kind: "input", id: delay()!.id, value: "500" })
		await waitFor(() => expect(commands).toContainEqual({ _tag: "SetSidebarDelay", ms: 500 }))
	} finally {
		doc.dispose()
	}
})

it("draws a range as Chromium's: an 8 point track 140 long under a 16 point thumb", async () => {
	const { doc, patches } = settings("Appearance")
	try {
		await waitFor(() => expect(doc.find("settings-range")).toBeDefined())
		const { named, tagged } = projected(patches)
		const range = tagged("input").find((item) => item.attrs.slider !== undefined)
		expect(range?.attrs).toMatchObject({ width: "140", height: "16", slider: "8 16" })
		expect(range?.attrs).not.toHaveProperty("opacity")
		// `min-width: 5ch`, so the track does not move as the figure changes.
		expect(named("settings-range-value")[0]?.attrs).toMatchObject({ minWidth: "40.5" })
	} finally {
		doc.dispose()
	}
})

it("keeps a theme's column as wide as the others whatever its name is", async () => {
	const { doc, patches } = settings("Appearance")
	try {
		await waitFor(() => expect(doc.find("settings-theme")).toBeDefined())
		const { named } = projected(patches)
		expect(named("settings-themes")[0]?.attrs).toMatchObject({ gap: "14" })
		for (const name of ["settings-theme", "settings-theme-pick", "settings-theme-name"])
			expect(named(name)[0]?.attrs, name).toMatchObject({ shrink: "1" })
		expect(named("settings-theme-swatch")[0]?.attrs).toMatchObject({ hoverScale: "1.03" })
	} finally {
		doc.dispose()
	}
})

it("opens a profile's menu where its button is", async () => {
	const { doc, patches, commands } = settings("Profiles")
	try {
		await waitFor(() => expect(doc.find("settings-icon-button")).toBeDefined())
		// The native side reports where an `anchor` is with its click.
		expect(projected(patches).named("settings-icon-button")[0]?.attrs).toMatchObject({ anchor: "1" })
		doc.input({ kind: "click", id: doc.find("settings-icon-button")!, rect: [865, 232, 30, 30] })
		await waitFor(() => expect(commands).toContainEqual(expect.objectContaining({ x: 880, y: 247 })))
		expect(commands.at(-1)).toMatchObject({ _tag: "ShowProfileMenu" })
	} finally {
		doc.dispose()
	}
})

it("names what its parts do under the pointer as their `:hover` rules do", async () => {
	const { doc, patches } = settings("General")
	try {
		await waitFor(() => expect(doc.find("settings-card")).toBeDefined())
		const { named, tagged } = projected(patches)
		// `background: var(--key)` takes the place of the control's own fill, where a wash over it
		// would light a dark sheet's button, whose two fills are the same.
		const buttons = named("settings-button")
		const open = buttons.find((item) => item.attrs.disabled === undefined)?.attrs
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
		// `.settings-section:hover .settings-tile`: the row says where the pointer is, its tile tilts.
		const rows = named("settings-section")
		expect(rows.every((row) => row.attrs.hot === "1")).toBe(true)
		const tiles = new Set(rows.flatMap((row) => row.children))
		const tilted = named("settings-tile").filter((tile) => tiles.has(tile.id))
		expect(tilted).toHaveLength(rows.length)
		expect(tilted.every((tile) => tile.attrs.hotPose === "1.06 -4")).toBe(true)
		// `.settings-segment:hover .settings-window`: a ring 2 wide outside the picture not chosen.
		const chosen = new Set(named("selected").flatMap((segment) => segment.children))
		for (const picture of named("settings-window"))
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
		await waitFor(() => expect(doc.find("settings-card")).toBeDefined())
		const { named, tagged } = projected(patches)
		for (const name of ["settings-nav", "settings-content"])
			expect(named(name)[0]?.attrs).toMatchObject({ scroll: "1", scrollBar: "1" })
		// `.settings-nav::before` and `::after`: the theme at 0.4, under its noise in 120px tiles.
		expect(named("settings-nav")[0]?.attrs).toMatchObject({ backdrop: "0.4", grainTile: "120" })
		const said = (name: string) => {
			const lines = new Set(named(name).flatMap((part) => part.children))
			return tagged("text").filter((text) => lines.has(text.id))
		}
		expect(said("settings-row-detail").length).toBeGreaterThan(0)
		// A word, not a number: the layout gives the text its room.
		for (const text of said("settings-row-detail"))
			expect(text.attrs).toMatchObject({ wrap: "1", pretty: "wrap" })
		for (const text of said("settings-row-label")) expect(text.attrs.pretty).toBeUndefined()
	} finally {
		doc.dispose()
	}
})

it("puts a profile's name back on Escape, and closes the sheet on the next one", async () => {
	const { doc, patches, commands } = settings("Profiles")
	try {
		await waitFor(() => expect(doc.find("settings-profile-name")).toBeDefined())
		const field = doc.find("settings-profile-name")!
		const shown = () => projected(patches).named("settings-profile-name")[0]?.attrs.value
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
