import { COMMANDS } from "@bark/control"
import { describe, expect, it } from "vitest"
import { renderCommandsSkill, renderSkill } from "./commands/skills.ts"

describe("renderSkill", () => {
	it("renders the concise core guide by default with version and safety notes", () => {
		const out = renderSkill({ version: "1.2.3" })
		expect(out).toContain("v1.2.3")
		expect(out).toContain("<untrusted-page-content>")
		expect(out).toContain("group_create")
		expect(out).not.toContain("```ts")
	})

	it("lists every command from COMMANDS in the commands reference", () => {
		const out = renderCommandsSkill()
		for (const tag of Object.keys(COMMANDS)) {
			expect(out).toContain(`\`${tag}\``)
		}
	})

	it("renders code-mode API signatures when asked", () => {
		const out = renderSkill({ version: "1.2.3", ref: "code" })
		expect(out).toContain("## Code mode API")
		expect(out).toContain("bark.snapshot(")
		expect(out).toContain("bark.click(")
	})

	it("combines core, commands and code references with --full", () => {
		const out = renderSkill({ version: "1.2.3", full: true })
		expect(out).toContain("## Core loop")
		expect(out).toContain("## Commands & MCP tools")
		expect(out).toContain("## Code mode API")
	})
})
