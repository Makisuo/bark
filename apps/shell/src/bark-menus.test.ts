import { describe, expect, it } from "vitest"
import { buildMenu } from "./bark-menus.ts"
import { MenuItem } from "@bark/engine/desktop"

describe("buildMenu", () => {
	it("numbers the actions depth first and keeps what each runs", () => {
		const ran: Array<string> = []
		const { entries, runs } = buildMenu([
			MenuItem.Action({ label: "Pin Tab", run: () => ran.push("pin") }),
			MenuItem.Submenu({
				label: "Move to Folder",
				items: [
					MenuItem.Action({ label: "Work", checked: true, run: () => ran.push("work") }),
					MenuItem.Action({ label: "Play", checked: false, run: () => ran.push("play") }),
				],
			}),
			MenuItem.Separator(),
			MenuItem.Action({ label: "Close Tab", enabled: false, run: () => ran.push("close") }),
		])
		expect(entries).toEqual([
			{ _tag: "Action", id: 0, label: "Pin Tab", enabled: true, checked: null },
			{
				_tag: "Submenu",
				label: "Move to Folder",
				enabled: true,
				items: [
					{ _tag: "Action", id: 1, label: "Work", enabled: true, checked: true },
					{ _tag: "Action", id: 2, label: "Play", enabled: true, checked: false },
				],
			},
			{ _tag: "Separator" },
			{ _tag: "Action", id: 3, label: "Close Tab", enabled: false, checked: null },
		])
		runs.get(2)?.()
		runs.get(0)?.()
		expect(ran).toEqual(["play", "pin"])
	})

	it("keeps headers and leaves out the system's editing items", () => {
		const { entries, runs } = buildMenu([
			MenuItem.Header({ label: "Pull Requests" }),
			MenuItem.Edit({ role: "Copy" }),
		])
		expect(entries).toEqual([{ _tag: "Header", label: "Pull Requests" }])
		expect(runs.size).toBe(0)
	})
})
