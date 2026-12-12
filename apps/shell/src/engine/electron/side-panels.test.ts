import { describe, expect, it } from "vitest"
import type { SidePanelRequest } from "@bark/engine"
import {
	defaultPanelPath,
	hasSidePanelPermission,
	makeSidePanels,
	panelUrl,
	savedSidePanels,
} from "./side-panels.ts"

const PANEL_EXT = "abcdefghijklmnopabcdefghijklmnop"
const OTHER = "ponmlkjihgfedcbaponmlkjihgfedcba"
const PANEL = `chrome-extension://${PANEL_EXT}/sidepanel.html`

const setUp = (
	manifest: unknown = { permissions: ["sidePanel"], side_panel: { default_path: "sidepanel.html" } },
) => {
	const requests: Array<SidePanelRequest> = []
	const panels = makeSidePanels({
		manifestOf: (id) => (id === PANEL_EXT ? manifest : undefined),
		request: (request) => void requests.push(request),
	})
	return { panels, requests }
}

describe("the manifest", () => {
	it("gives chrome.sidePanel only with the permission", () => {
		expect(hasSidePanelPermission({ permissions: ["tabs", "sidePanel"] })).toBe(true)
		expect(hasSidePanelPermission({ permissions: ["tabs"] })).toBe(false)
		expect(hasSidePanelPermission({})).toBe(false)
		expect(hasSidePanelPermission(undefined)).toBe(false)
	})

	it("names the panel's page by side_panel.default_path", () => {
		expect(defaultPanelPath({ side_panel: { default_path: "panel/index.html" } })).toBe(
			"panel/index.html",
		)
		expect(defaultPanelPath({ permissions: ["sidePanel"] })).toBeUndefined()
	})
})

describe("panelUrl", () => {
	it("keeps a page within the extension", () => {
		expect(panelUrl(PANEL_EXT, "sidepanel.html")).toBe(PANEL)
		expect(panelUrl(PANEL_EXT, "/a/b.html?x=1")).toBe(`chrome-extension://${PANEL_EXT}/a/b.html?x=1`)
		expect(panelUrl(PANEL_EXT, `chrome-extension://${OTHER}/x.html`)).toBeUndefined()
		expect(panelUrl(PANEL_EXT, "https://example.com/")).toBeUndefined()
		expect(panelUrl(PANEL_EXT, "http://[")).toBeUndefined()
		expect(panelUrl(PANEL_EXT, `chrome-extension://other@${PANEL_EXT}/panel.html`)).toBeUndefined()
	})
})

describe("makeSidePanels", () => {
	it("leaves toolbar clicks alone without permission or with an invalid manifest path", () => {
		const denied = setUp({ side_panel: { default_path: "panel.html" } })
		expect(denied.panels.clicked(PANEL_EXT, false)).toBe(false)
		expect(denied.requests).toEqual([])
		const malformed = setUp({ permissions: ["sidePanel"], side_panel: { default_path: "http://[" } })
		expect(malformed.panels.clicked(PANEL_EXT, false)).toBe(false)
		expect(malformed.requests).toEqual([])
	})

	it("opens the panel on a toolbar click once the extension asks for it", () => {
		const { panels, requests } = setUp()
		expect(panels.clicked(PANEL_EXT, true)).toBe(false)
		panels.call(PANEL_EXT, "setPanelBehavior", { openPanelOnActionClick: true })
		expect(panels.call(PANEL_EXT, "getPanelBehavior", undefined)).toEqual({
			openPanelOnActionClick: true,
		})
		expect(panels.clicked(PANEL_EXT, true)).toBe(true)
		expect(requests).toEqual([{ _tag: "Toggle", extension: PANEL_EXT, url: PANEL }])
	})

	it("opens the panel of an extension that never said, and does not listen to the click", () => {
		const { panels, requests } = setUp()
		expect(panels.call(PANEL_EXT, "getPanelBehavior", undefined)).toEqual({
			openPanelOnActionClick: false,
		})
		expect(panels.clicked(PANEL_EXT, false)).toBe(true)
		expect(requests).toEqual([{ _tag: "Toggle", extension: PANEL_EXT, url: PANEL }])
	})

	it("leaves the click to an extension that said its button does not open the panel", () => {
		const { panels, requests } = setUp()
		panels.call(PANEL_EXT, "setPanelBehavior", { openPanelOnActionClick: false })
		expect(panels.clicked(PANEL_EXT, false)).toBe(false)
		expect(requests).toEqual([])
	})

	it("leaves a click to action.onClicked with no panel to open", () => {
		const { panels, requests } = setUp({ permissions: ["sidePanel"] })
		panels.call(PANEL_EXT, "setPanelBehavior", { openPanelOnActionClick: true })
		expect(panels.clicked(PANEL_EXT, true)).toBe(false)
		panels.call(PANEL_EXT, "setOptions", { path: "later.html" })
		expect(panels.clicked(PANEL_EXT, true)).toBe(true)
		expect(requests).toEqual([
			{ _tag: "Navigate", extension: PANEL_EXT, url: `chrome-extension://${PANEL_EXT}/later.html` },
			{ _tag: "Toggle", extension: PANEL_EXT, url: `chrome-extension://${PANEL_EXT}/later.html` },
		])
	})

	it("opens and closes the panel when asked", () => {
		const { panels, requests } = setUp()
		panels.call(PANEL_EXT, "open", { windowId: 1 })
		panels.call(PANEL_EXT, "close", { windowId: 1 })
		expect(requests).toEqual([
			{ _tag: "Open", extension: PANEL_EXT, url: PANEL },
			{ _tag: "Close", extension: PANEL_EXT },
		])
		expect(() => panels.call(PANEL_EXT, "open", {})).toThrow("windowId or a tabId")
	})

	it("closes the panel when disabled, and will not open it then", () => {
		const { panels, requests } = setUp()
		panels.call(PANEL_EXT, "setOptions", { enabled: false })
		expect(panels.call(PANEL_EXT, "getOptions", {})).toEqual({ path: "sidepanel.html", enabled: false })
		expect(requests).toEqual([{ _tag: "Close", extension: PANEL_EXT }])
		expect(() => panels.call(PANEL_EXT, "open", { tabId: 3 })).toThrow("No active side panel")
	})

	it("keeps no panel for one tab", () => {
		const { panels, requests } = setUp()
		panels.call(PANEL_EXT, "setOptions", { tabId: 4, path: "tab.html" })
		expect(panels.call(PANEL_EXT, "getOptions", {})).toEqual({ path: "sidepanel.html", enabled: true })
		expect(requests).toEqual([])
	})

	it("refuses an extension without the permission, a bad argument and a page outside the extension", () => {
		const { panels } = setUp()
		expect(() => panels.call(OTHER, "getOptions", {})).toThrow("lacks the sidePanel permission")
		expect(() => panels.call(PANEL_EXT, "setPanelBehavior", { openPanelOnActionClick: "yes" })).toThrow(
			"Invalid argument",
		)
		expect(() => panels.call(PANEL_EXT, "setOptions", { path: "https://example.com/" })).toThrow(
			"Invalid side panel path",
		)
	})
})

describe("saved settings", () => {
	it("open the panel on a toolbar click after a restart", () => {
		const manifest = { permissions: ["sidePanel"], side_panel: { default_path: "sidepanel.html" } }
		let saved = ""
		const first = makeSidePanels({
			manifestOf: () => manifest,
			request: () => undefined,
			save: (settings) => void (saved = savedSidePanels.write(settings)),
		})
		first.call(PANEL_EXT, "setPanelBehavior", { openPanelOnActionClick: true })

		const requests: Array<SidePanelRequest> = []
		const restarted = makeSidePanels({
			manifestOf: () => manifest,
			request: (request) => void requests.push(request),
			saved: savedSidePanels.read(saved),
		})
		expect(restarted.clicked(PANEL_EXT, true)).toBe(true)
		expect(requests).toEqual([{ _tag: "Toggle", extension: PANEL_EXT, url: PANEL }])
	})

	it("uses an updated manifest path when only the click behavior was saved", () => {
		const manifest = { permissions: ["sidePanel"], side_panel: { default_path: "old.html" } }
		const { panels, requests } = setUp(manifest)
		panels.call(PANEL_EXT, "setPanelBehavior", { openPanelOnActionClick: true })
		manifest.side_panel.default_path = "new.html"
		expect(panels.clicked(PANEL_EXT, true)).toBe(true)
		expect(requests).toEqual([
			{ _tag: "Toggle", extension: PANEL_EXT, url: `chrome-extension://${PANEL_EXT}/new.html` },
		])
	})

	it("read as none when missing or unreadable", () => {
		expect(savedSidePanels.read(undefined).size).toBe(0)
		expect(savedSidePanels.read("{not json").size).toBe(0)
	})
})
