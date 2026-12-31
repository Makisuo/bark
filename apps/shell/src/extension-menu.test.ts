import type { MenuItem } from "@bark/engine/desktop"
import { describe, expect, it } from "vitest"
import { extensionMenu } from "./extension-menu.ts"

const labels = (items: ReadonlyArray<MenuItem>) =>
	items.map((item) => ("label" in item ? item.label : item._tag))

const press = (items: ReadonlyArray<MenuItem>, label: string) =>
	items.forEach((item) => {
		if (item._tag === "Action" && item.label === label) item.run()
	})

const menuOf = (extension: Partial<Parameters<typeof extensionMenu>[0]>) => {
	const ran: Array<string> = []
	const items = extensionMenu(
		{ name: "Dark Reader", pinned: true, options: undefined, removable: true, ...extension },
		{
			openStorePage: () => void ran.push("store"),
			openOptions: (url) => void ran.push(url),
			togglePinned: () => void ran.push("pin"),
			manage: () => void ran.push("manage"),
			remove: () => void ran.push("remove"),
		},
	)
	return { items, ran }
}

describe("extensionMenu", () => {
	it("offers what Chrome's own menu of a button does, and runs what is chosen", () => {
		const { items, ran } = menuOf({ options: "chrome-extension://reader/options.html" })
		expect(labels(items)).toEqual([
			"Dark Reader",
			"Separator",
			"Options",
			"Unpin from the Address Bar",
			"Separator",
			"Manage Extensions…",
			"Remove from Bark…",
		])
		for (const label of labels(items)) press(items, label)
		expect(ran).toEqual(["store", "chrome-extension://reader/options.html", "pin", "manage", "remove"])
	})

	it("leaves out what the extension or the profile has not got", () => {
		const { items } = menuOf({ pinned: false, removable: false })
		expect(labels(items)).toEqual([
			"Dark Reader",
			"Separator",
			"Pin to the Address Bar",
			"Separator",
			"Manage Extensions…",
		])
	})
})
