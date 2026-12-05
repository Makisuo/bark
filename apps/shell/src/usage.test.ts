import { ShellCommand, TabId } from "@bark/protocol"
import { Option } from "effect"
import { describe, expect, it } from "vitest"
import { actionUsage, commandUsage, processGoneUsage } from "./usage.ts"

describe("commandUsage", () => {
	it("counts a feature being used, with the fixed words it chose", () => {
		const moved = ShellCommand.cases.MoveTab.make({ id: TabId.make("tab-1"), zone: "Pinned", index: 0 })
		expect(commandUsage(moved)).toEqual(
			Option.some({ name: "command_used", attributes: { command: "MoveTab", zone: "Pinned" } }),
		)
	})

	it("never sends what was typed or where a page is", () => {
		const opened = ShellCommand.cases.OpenTab.make({ input: "https://example.com/secret" })
		expect(commandUsage(opened)).toEqual(
			Option.some({ name: "command_used", attributes: { command: "OpenTab" } }),
		)
	})

	it("leaves out what happens many times a minute", () => {
		expect(commandUsage(ShellCommand.cases.SelectTab.make({ id: TabId.make("tab-1") }))).toEqual(
			Option.none(),
		)
		expect(commandUsage(ShellCommand.cases.ResizeSidebar.make({ width: 300 }))).toEqual(Option.none())
	})
})

describe("actionUsage", () => {
	it("names the action and where it was asked for", () => {
		expect(actionUsage("TogglePin", "Menu")).toEqual({
			name: "action_used",
			attributes: { action: "TogglePin", from: "Menu" },
		})
	})
})

describe("processGoneUsage", () => {
	it("says which kind of process went and why", () => {
		expect(processGoneUsage("GPU", "crashed")).toEqual({
			name: "process_gone",
			attributes: { process: "GPU", reason: "crashed" },
		})
	})

	it("keeps an engine's name to the words an event may carry", () => {
		expect(processGoneUsage("Pepper Plugin Broker", "launch-failed").attributes).toEqual({
			process: "Pepper_Plugin_Broker",
			reason: "launch-failed",
		})
	})
})
