import { waitFor } from "./wait-for.ts"
import { type MenuEntry, MenuId } from "@bark/protocol"
import { expect, it } from "vitest"
import { testBrowser } from "../test-shell.ts"
import { documentFixture } from "./fixture.ts"
import type { Patch } from "./Host.ts"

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

const openMenu = () =>
	documentFixture("view=overlay", {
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

it("keeps a menu's rows as the pointer moves the highlight, so a press and its release land on one row", async () => {
	const { doc, patches, commands } = openMenu()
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
		// Rune says the pointer entered a row, then another: each moves the highlight there.
		for (const label of ["Copy Link", "Duplicate"]) {
			doc.input({ id: id(label), kind: "pointerenter" })
			await waitFor(() => expect(rows().get(label)?.attrs.class).toContain("highlighted"))
		}
		// The rows are the parts they were: made anew, the pointer would be over a new part, and Rune
		// would let go of a press on one that is gone, which is no click.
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
