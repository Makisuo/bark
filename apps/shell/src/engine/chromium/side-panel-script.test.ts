import { runInNewContext } from "node:vm"
import { expect, it } from "vitest"
import { SIDE_PANEL_SCRIPT, SIDE_PANEL_TOLD } from "./side-panel-script.ts"

/** A panel's page, whose Chrome takes it for a tab until the script runs. */
const panel = () => ({ Promise, chrome: { tabs: { getCurrent: Array.prototype.at } } })

it("answers tabs.getCurrent with no tab, by its promise and by its callback", async () => {
	const page = panel()
	expect(runInNewContext(SIDE_PANEL_TOLD, page)).toBe(false)
	runInNewContext(SIDE_PANEL_SCRIPT, page)
	expect(runInNewContext(SIDE_PANEL_TOLD, page)).toBe(true)
	expect(await runInNewContext("chrome.tabs.getCurrent()", page)).toBeUndefined()
	expect(
		await runInNewContext("new Promise((done) => chrome.tabs.getCurrent((tab) => done([tab])))", page),
	).toEqual([undefined])
})

it("leaves a page without chrome.tabs as it is", () => {
	const page = { chrome: { runtime: {} } }
	runInNewContext(SIDE_PANEL_SCRIPT, page)
	expect(page).toEqual({ chrome: { runtime: {} } })
})
