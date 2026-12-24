import { Overlay } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { givesWayToExtension } from "./overlay.ts"

const anchor = { x: 0, y: 0, width: 28, height: 28 }

describe("givesWayToExtension", () => {
	it("closes the palette, a menu, a panel and the find bar for an extension's keys", () => {
		const light = [
			Overlay.cases.Palette.make({ mode: "NewTab" }),
			Overlay.cases.Menu.make({}),
			Overlay.cases.SiteControls.make({ anchor }),
			Overlay.cases.Downloads.make({ anchor, expanded: true }),
			Overlay.cases.Find.make({ request: 1, searched: false, matches: 0, active: 0 }),
		]
		expect(light.filter((overlay) => !givesWayToExtension(overlay))).toEqual([])
	})

	it("keeps what holds something of the person's, or waits on an answer", () => {
		const held = [
			Overlay.cases.Intro.make({ onboarding: true }),
			Overlay.cases.ArcImport.make({}),
			Overlay.cases.ChromiumImport.make({}),
			Overlay.cases.Settings.make({ section: null }),
			Overlay.cases.ThemeEditor.make({}),
			Overlay.cases.Feedback.make({ sending: false, failed: false }),
			Overlay.cases.Peek.make({}),
			Overlay.cases.SignIn.make({}),
			Overlay.cases.PermissionPrompt.make({}),
		]
		expect(held.filter(givesWayToExtension)).toEqual([])
	})
})
