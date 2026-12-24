import { waitFor } from "./wait-for.ts"
import { type ArcItem, type BrowserState, ThemeId } from "@bark/protocol"
import { expect, it } from "vitest"
import { testBrowser } from "../test-shell.ts"
import { documentFixture } from "./fixture.ts"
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

/** The parts drawn with `name` among their classes, in the order they were first sent. */
const parts = (items: ReadonlyMap<number, Item>, name: string) =>
	[...items.values()].filter((item) => item.attrs.class?.split(" ").includes(name))

/** The one part with `name` inside the part `within`. */
const inside = (items: ReadonlyMap<number, Item>, within: Item, name: string): Item | undefined => {
	for (const id of within.children) {
		const child = items.get(id)
		if (!child) continue
		if (child.attrs.class?.split(" ").includes(name)) return child
		const deeper = inside(items, child, name)
		if (deeper) return deeper
	}
	return undefined
}

const tab = (id: string, title: string): ArcItem => ({
	id,
	url: `https://${id}.example/`,
	title,
	favicon: null,
	folders: [],
})

const ready: BrowserState = {
	...testBrowser,
	overlay: { _tag: "ArcImport" },
	arcImport: {
		_tag: "Ready",
		library: {
			favorites: [tab("github", "GitHub")],
			spaces: [
				{
					id: "work",
					title: "Work",
					icon: null,
					colors: ["#3b82f6", "#a855f7"],
					pinned: [tab("plan", "Plan")],
					today: [],
				},
				{
					id: "empty",
					title: "Empty",
					icon: null,
					colors: ["#3b82f6", "#a855f7"],
					pinned: [],
					today: [],
				},
			],
			cookies: { count: 12, sites: 3 },
			extensions: [],
			archived: 0,
		},
	},
}

it("washes a ticked card with its space's own colours and draws an unticked one flat", async () => {
	const { doc, patches } = documentFixture("view=overlay", ready)
	try {
		await waitFor(() => expect(parts(projected(patches), "arc-space")).toHaveLength(2))
		const work = () => parts(projected(patches), "arc-space")[0]!
		// `color-mix(in srgb, var(--arc-from) 17%, transparent)` at the card's left, the web's own white under it.
		expect(work().attrs.linear).toMatch(/^100 #3b82f62b 0 #a855f714 0\.5 /)
		expect(work().attrs.fill).toBe("#ffffff")
		expect(inside(projected(patches), work(), "arc-tick")?.attrs.linear).toBeDefined()
		// A space with nothing pinned cannot be ticked: it lies flat and its tick keeps only its place.
		const [, empty] = parts(projected(patches), "arc-space")
		expect(empty?.attrs.fill).toBeUndefined()
		expect(inside(projected(patches), empty!, "arc-tick")?.attrs.opacity).toBe("0")

		doc.input({ id: work().id, kind: "click" })
		await waitFor(() => expect(work().attrs.fill).toBeUndefined())
		// Nothing in the card has a class that says so: its parts are drawn again with the card.
		const items = projected(patches)
		expect(work().attrs.linear).toBeUndefined()
		const tick = inside(items, work(), "arc-tick")
		expect(tick?.attrs.linear).toBeUndefined()
		expect(tick?.attrs.ring).toBe("#2c1a113d")
		expect(inside(items, tick!, "icon")?.attrs.hidden).toBe("1")
		expect(inside(items, work(), "arc-swatch")?.attrs.opacity).toBe("0.9")
	} finally {
		doc.dispose()
	}
})

it("draws the sheet in the theme's scheme and colour, and no wider than the window", async () => {
	const { doc, patches, state } = documentFixture("view=overlay", { ...ready, appearance: "Dark" })
	try {
		await waitFor(() => expect(doc.find("arc-sheet")).toBeDefined())
		const sheet = () => projected(patches).get(doc.find("arc-sheet")!)!.attrs
		// Bark's own `--site-surface-top` and `--text` in its dark scheme.
		expect(sheet()).toMatchObject({ fill: "#42261cf7", fillEnd: "#2f1a13f7", color: "#f8ece2" })
		expect(sheet()).toMatchObject({ width: "560", radius: "24" })
		expect(projected(patches).get(doc.find("arc-scrim")!)?.attrs.fill).toBe("#0803018a")

		state({ ...ready, appearance: "Light" })
		await waitFor(() => expect(sheet().fill).toBe("#fff9f3f7"))
		expect(projected(patches).get(doc.find("arc-scrim")!)?.attrs.fill).toBe("#3a1e1047")

		// Ocean turns the surface, its edges and its focus ring to its own blue.
		state({ ...ready, appearance: "Light", themeId: ThemeId.make("ocean") })
		await waitFor(() => expect(sheet().fill).not.toBe("#fff9f3f7"))
		const channels = (color: string | undefined) =>
			(/^#(..)(..)(..)/.exec(color ?? "") ?? []).slice(1).map((channel) => Number.parseInt(channel, 16))
		const [r, , b] = channels(sheet().fillEnd)
		expect(b).toBeGreaterThan(r!)
		expect(sheet().shadows).not.toContain("#421e0c")
		state({ ...ready, appearance: "Light" })
		await waitFor(() => expect(sheet().fill).toBe("#fff9f3f7"))

		// `width: min(560px, calc(100vw - 32px))` and `max-height: min(720px, calc(100vh - 48px))`.
		doc.resize({ width: 400, height: 500 })
		await waitFor(() => expect(sheet()).toMatchObject({ width: "368", maxHeight: "452" }))
		// `@media (max-width: 500px)`: a space's tabs give their room to its name.
		const [work] = parts(projected(patches), "arc-space")
		expect(inside(projected(patches), work!, "arc-tiles")?.attrs.hidden).toBe("1")
	} finally {
		doc.dispose()
	}
})

it("balances the sheet's heading text in the room its header leaves", async () => {
	const { doc, patches } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "ArcImport" },
		arcImport: { _tag: "NotFound" },
	})
	try {
		await waitFor(() => expect(doc.find("arc-detail")).toBeDefined())
		const detail = projected(patches).get(doc.find("arc-detail")!)!
		// 560 less the header's 28 a side. The text itself carries it, so it is set as one paragraph.
		expect(detail.attrs.balance).toBe("504")
		const words = projected(patches).get(detail.children[0]!)
		expect(words?.attrs).toMatchObject({ balance: "504", wrap: "1" })
		expect(words?.attrs.width).toBeUndefined()
	} finally {
		doc.dispose()
	}
})

it("says the whole promise about passwords beside a long Import button", async () => {
	const { doc, patches } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "ChromiumImport" },
		chromiumImport: {
			_tag: "Ready",
			profiles: [
				{
					id: "work",
					name: "Work",
					browser: "Chrome",
					bookmarks: 120,
					bookmarksProblem: null,
					icon: null,
					history: true,
				},
			],
		},
	})
	try {
		await waitFor(() => expect(doc.find("arc-note")).toBeDefined())
		const items = projected(patches)
		const note = items.get(items.get(doc.find("arc-note")!)!.children[0]!)
		expect(note?.text).toBe("Passwords and sign-ins stay where they are.")
		// One line of it is cut to "Passwords and sign-ins…" in the room the buttons leave.
		expect(note?.attrs.wrap).toBe("1")
	} finally {
		doc.dispose()
	}
})

it("draws each browser's own icon, and its first letter where there is none", async () => {
	const icon = "bark-icon://abcdef0123456789abcd"
	const profile = { name: "Work", bookmarks: 3, bookmarksProblem: null, history: true }
	const { doc, patches } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "ChromiumImport" },
		chromiumImport: {
			_tag: "Ready",
			profiles: [
				{ ...profile, id: "dia", browser: "Dia", icon },
				{ ...profile, id: "firefox", browser: "Firefox", icon: null },
			],
		},
	})
	try {
		await waitFor(() => expect(parts(projected(patches), "arc-space")).toHaveLength(2))
		const items = projected(patches)
		const swatches = parts(items, "arc-space").map((card) => inside(items, card, "arc-swatch")!)
		const drawn = swatches.map((swatch) => items.get(swatch.children[0]!))
		// The letter stands in until the picture arrives, or if it never does.
		expect(drawn[0]).toMatchObject({ tag: "img", attrs: { src: icon, monogram: "D" } })
		expect(swatches[0]?.attrs).toMatchObject({ width: "48", "margin-left": "-4" })
		expect(swatches[0]?.attrs.linear).toBeUndefined()
		expect(drawn[1]?.text).toBe("F")
		expect(swatches[1]?.attrs.linear).toBeDefined()
	} finally {
		doc.dispose()
	}
})
