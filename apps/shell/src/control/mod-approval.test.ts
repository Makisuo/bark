import type { ModManifest } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { bundleShown, modReach } from "./Control.ts"

const widget: ModManifest = {
	manifestVersion: 1,
	id: "tracker",
	name: "Tracker",
	ui: { source: "start()", toolbar: { width: 52 } },
}

describe("approving agent mod saves", () => {
	it("lets an allowance cover new code but not further reach", () => {
		const allowed = modReach(widget)
		expect(
			modReach({ ...widget, name: "Renamed", ui: { source: "start(2)", sidebar: { height: 80 } } }),
		).toBe(allowed)
		for (const further of [
			{ ...widget, id: "other" },
			{ ...widget, ui: { ...widget.ui, source: "start()", state: "profile" as const } },
			{ ...widget, content: { host: "example.org", css: "a{}" } },
			{ ...widget, content: { host: "example.org", js: "go()" } },
			{ ...widget, ui: undefined, commands: [{ title: "Open", url: "https://example.org/" }] },
		])
			expect(modReach(further)).not.toBe(allowed)
		expect(modReach({ ...widget, content: { host: "example.org", css: "b{}" } })).toBe(
			modReach({ ...widget, content: { host: "example.org", css: "a{}" } }),
		)
	})
	it("shows a large bundle's length and its start", () => {
		expect(bundleShown("start()")).toBe("Custom UI code:\nstart()")
		const shown = bundleShown("x".repeat(20_000))
		expect(shown).toContain("20,000 characters")
		expect(shown.length).toBeLessThan(3_100)
	})
})
