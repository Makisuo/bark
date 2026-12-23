import { type BrowserState, FolderId, type MenuEntry, MenuId, ProfileId } from "@bark/protocol"
import { expect, it } from "vitest"
import { testBrowser } from "../test-shell.ts"
import { documentFixture, littleState, sidebar } from "./fixture.ts"
import type { Patch } from "./Host.ts"
import { waitFor } from "./wait-for.ts"

function projected(patches: readonly string[]) {
	const items = new Map<number, Patch["put"][number]>()
	for (const line of patches) {
		// SAFETY: every line the document writes for its surface is one encoded `Patch`.
		const patch = JSON.parse(line) as Patch
		for (const id of patch.drop) items.delete(id)
		for (const item of patch.put) items.set(item.id, item)
	}
	return items
}

const action = (id: number, label: string): MenuEntry => ({
	_tag: "Action",
	id,
	label,
	enabled: true,
	checked: null,
})

it("keeps a menu's rows as the pointer moves the highlight, so a press and its release land on one row", async () => {
	const { doc, patches, commands } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "Menu" },
		menu: {
			id: MenuId.make(7),
			label: "Tab",
			x: 120,
			y: 80,
			viewport: { width: 900, height: 600 },
			items: [action(1, "Copy Link"), action(2, "Duplicate"), action(3, "Close Tab")],
		},
	})
	try {
		const rows = () =>
			new Map(
				[...projected(patches).values()]
					.filter((item) => item.attrs.class?.split(" ").includes("bark-menu-row"))
					.map((item) => [item.attrs.label, item]),
			)
		await waitFor(() => expect(rows().size).toBe(3))
		const before = new Map([...rows()].map(([label, item]) => [label, item.id]))
		const id = (label: string) => before.get(label)!
		for (const label of ["Copy Link", "Duplicate"]) {
			doc.input({ id: id(label), kind: "pointerenter" })
			await waitFor(() => expect(rows().get(label)?.attrs.class).toContain("highlighted"))
		}
		expect(new Map([...rows()].map(([label, item]) => [label, item.id]))).toEqual(before)
		expect(rows().get("Copy Link")?.attrs.class).not.toContain("highlighted")
		expect(doc.input({ id: id("Duplicate"), kind: "click" })).toBe(true)
		await waitFor(() =>
			expect(commands).toContainEqual(expect.objectContaining({ _tag: "ChooseMenuItem", item: 2 })),
		)
	} finally {
		doc.dispose()
	}
})

const withSubmenu: BrowserState = {
	...testBrowser,
	overlay: { _tag: "Menu" },
	menu: {
		id: MenuId.make(8),
		label: "Tab",
		x: 120,
		y: 80,
		viewport: { width: 900, height: 600 },
		items: [
			action(1, "Copy Link"),
			{ _tag: "Submenu", label: "Move to Folder", enabled: true, items: [action(2, "Reading")] },
			action(3, "Duplicate"),
		],
	},
}

/** What a menu with a submenu has drawn after `patches`: its parts by class, a row by label, and the root's ids. */
function menuParts(patches: readonly string[]) {
	const all = [...projected(patches).values()]
	const items = (name: string) => all.filter((item) => item.attrs.class?.split(" ").includes(name))
	const row = (label: string) => items("bark-menu-row").find((item) => item.attrs.label === label)
	const root = () => [
		items("bark-menu").find((item) => !item.attrs.class?.includes("submenu"))?.id,
		row("Copy Link")?.id,
		row("Move to Folder")?.id,
		row("Duplicate")?.id,
	]
	return { items, row, root }
}

it("keeps a menu's columns as a submenu opens and closes, so none of them appears anew", async () => {
	const { doc, patches } = documentFixture("view=overlay", withSubmenu)
	try {
		const menu = () => menuParts(patches)
		await waitFor(() => expect(menu().items("bark-menu-row")).toHaveLength(3))
		const before = menu().root()
		doc.input({ id: menu().row("Move to Folder")!.id, kind: "pointerenter" })
		await waitFor(() => expect(menu().items("bark-menu")).toHaveLength(2))
		expect(menu().root()).toEqual(before)
		doc.input({ id: menu().row("Duplicate")!.id, kind: "pointerenter" })
		await waitFor(() => expect(menu().items("bark-menu")).toHaveLength(1))
		expect(menu().root()).toEqual(before)
	} finally {
		doc.dispose()
	}
})

it("keeps a menu's root column as it closes with a submenu open, so only its exit plays", async () => {
	const { doc, patches, commands, state } = documentFixture("view=overlay", withSubmenu)
	try {
		const menu = () => menuParts(patches)
		await waitFor(() => expect(menu().items("bark-menu-row")).toHaveLength(3))
		doc.input({ id: menu().row("Move to Folder")!.id, kind: "pointerenter" })
		await waitFor(() => expect(menu().items("bark-menu")).toHaveLength(2))
		const before = menu().root()
		const open = patches.length
		state(testBrowser)
		await waitFor(() =>
			expect(commands).toContainEqual(expect.objectContaining({ _tag: "FinishedOverlayExit" })),
		)
		// The exit is over by now, so read the menu as it was drawn when it started to leave.
		const leaving = patches
			.map((_, at) => menuParts(patches.slice(0, at + 1)))
			.slice(open)
			.find((drawn) => drawn.items("bark-menu-layer")[0]?.attrs.class?.includes("leaving"))
		expect(leaving?.items("bark-menu")).toHaveLength(1)
		expect(leaving?.root()).toEqual(before)
	} finally {
		doc.dispose()
	}
})

it("keeps the New menu's rows as the pointer moves the highlight, so clicking a row runs its action", async () => {
	const { doc, patches, commands } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "NewMenu", anchor: { x: 200, y: 560, width: 28, height: 28 } },
	})
	try {
		const rows = () =>
			[...projected(patches).values()].filter((item) =>
				item.attrs.class?.split(" ").includes("new-menu-row"),
			)
		await waitFor(() => expect(rows().length).toBeGreaterThanOrEqual(2))
		const before = rows().map((item) => item.id)
		doc.input({ id: before[0]!, kind: "pointerenter" })
		await waitFor(() => expect(projected(patches).get(before[0]!)?.attrs.class).toContain("highlighted"))
		doc.input({ id: before[1]!, kind: "pointerenter" })
		await waitFor(() => expect(projected(patches).get(before[1]!)?.attrs.class).toContain("highlighted"))
		expect(rows().map((item) => item.id)).toEqual(before)
		expect(projected(patches).get(before[0]!)?.attrs.class).not.toContain("highlighted")
		expect(doc.input({ id: before[1]!, kind: "click" })).toBe(true)
		await waitFor(() => expect(commands.length).toBeGreaterThan(0))
	} finally {
		doc.dispose()
	}
})

it("keeps Little Arc's Open in rows as the pointer moves the highlight, so clicking moves the page", async () => {
	const work = { ...testBrowser.profiles[0]!, id: ProfileId.make("work"), name: "Work" }
	const state: BrowserState = {
		...littleState,
		profiles: [...testBrowser.profiles, work],
		littleArcs: littleState.littleArcs.map((little) => ({ ...little, move: { search: "" } })),
	}
	const { doc, patches, commands } = documentFixture("view=little-menu&id=first", state)
	try {
		const rows = () =>
			[...projected(patches).values()].filter((item) =>
				item.attrs.class?.split(" ").includes("little-move-row"),
			)
		await waitFor(() => expect(rows()).toHaveLength(2))
		const before = rows().map((item) => item.id)
		doc.input({ id: before[1]!, kind: "pointerenter" })
		await waitFor(() => expect(projected(patches).get(before[1]!)?.attrs.class).toContain("highlighted"))
		expect(rows().map((item) => item.id)).toEqual(before)
		expect(projected(patches).get(before[0]!)?.attrs.class).not.toContain("highlighted")
		expect(doc.input({ id: before[1]!, kind: "click" })).toBe(true)
		await waitFor(() =>
			expect(commands).toContainEqual(
				expect.objectContaining({ _tag: "MoveLittleArc", profile: work.id }),
			),
		)
	} finally {
		doc.dispose()
	}
})

it("keeps a folder preview's rows as the pointer moves the highlight, so clicking opens the tab", async () => {
	const base = sidebar(2)
	const folderId = FolderId.make("reading")
	const [first, second] = base.tabs
	const state: BrowserState = {
		...base,
		folders: [
			{
				id: folderId,
				profile: base.activeProfileId,
				name: "Reading",
				collapsed: true,
				parent: null,
				at: 0,
			},
		],
		tabs: [
			{ ...first!, zone: "Pinned", folder: folderId, url: "https://news.example/", title: "News" },
			{ ...second!, zone: "Pinned", folder: folderId, url: "https://docs.example/", title: "Docs" },
		],
		overlay: {
			_tag: "FolderPreview",
			folder: folderId,
			anchor: { x: 8, y: 120, width: 244, height: 36 },
			order: [first!.id, second!.id],
		},
	}
	const { doc, patches, commands } = documentFixture("view=overlay", state)
	try {
		const rows = () =>
			[...projected(patches).values()].filter((item) => item.attrs.class?.split(" ").includes("fp-row"))
		await waitFor(() => expect(rows()).toHaveLength(2))
		const before = rows().map((item) => item.id)
		doc.input({ id: before[1]!, kind: "pointerenter", x: 300, y: 180 })
		await waitFor(() => expect(projected(patches).get(before[1]!)?.attrs.class).toContain("highlighted"))
		expect(rows().map((item) => item.id)).toEqual(before)
		expect(projected(patches).get(before[0]!)?.attrs.class).not.toContain("highlighted")
		expect(doc.input({ id: before[1]!, kind: "click" })).toBe(true)
		await waitFor(() =>
			expect(commands).toContainEqual(expect.objectContaining({ _tag: "SelectTab", id: second!.id })),
		)
	} finally {
		doc.dispose()
	}
})
