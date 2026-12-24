import { Overlay } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { extensionKeysOver } from "./overlay.ts"

const anchor = { x: 0, y: 0, width: 28, height: 28 }

describe("extensionKeysOver", () => {
	it("closes the palette, a menu, a panel and the find bar for an extension's keys", () => {
		const light = [
			Overlay.cases.Palette.make({ mode: "NewTab" }),
			Overlay.cases.Menu.make({}),
			Overlay.cases.SiteControls.make({ anchor }),
			Overlay.cases.Downloads.make({ anchor, expanded: true }),
			Overlay.cases.Find.make({ request: 1, searched: false, matches: 0, active: 0 }),
		]
		expect(light.map(extensionKeysOver)).toEqual(light.map(() => "Close"))
	})

	it("clicks the button under a prompt, which stays and leaves the page the keyboard", () => {
		const prompts = [Overlay.cases.PermissionPrompt.make({}), Overlay.cases.EnginePrompt.make({})]
		expect(prompts.map(extensionKeysOver)).toEqual(["Leave", "Leave"])
		expect(extensionKeysOver(null)).toBe("Leave")
	})

	it("does nothing over what holds something of the person's", () => {
		const held = [
			Overlay.cases.Intro.make({ onboarding: true }),
			Overlay.cases.ArcImport.make({}),
			Overlay.cases.ChromiumImport.make({}),
			Overlay.cases.Settings.make({ section: null }),
			Overlay.cases.ThemeEditor.make({}),
			Overlay.cases.Feedback.make({ sending: false, failed: false }),
			Overlay.cases.Peek.make({}),
			Overlay.cases.SignIn.make({}),
		]
		expect(held.map(extensionKeysOver)).toEqual(held.map(() => "Nothing"))
	})
})
