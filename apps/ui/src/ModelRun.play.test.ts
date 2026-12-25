/**
 * The model fuzzer itself: a sequence must come to the same thing however fast the machine is, or a seed that
 * failed cannot be taken again, and one that passes says nothing.
 */
import type { BrowserState } from "@bark/protocol"
import { expect, it } from "vitest"
import type { Run } from "./fuzz/actions.ts"
import { runModel } from "./fuzz/model.ts"

/** A new profile opens the palette once its directory is made, which the disk answers in its own time. */
const NEW_PROFILE: Run = {
	flush: "queued",
	steps: [
		{ _tag: "FullScreen", value: false },
		{ _tag: "CloseTab", index: 0 },
		{ _tag: "RunAction", id: "NewProfile" },
		{ _tag: "OpenMenu", index: 0, fromSite: true },
		{ _tag: "FullScreen", value: true },
	],
}

/** How many profiles there are, what covers the page and how long the step took on the test's clock. */
const statesOf = async (run: Run, diskLatency?: number, afterAnswer?: number) => {
	const states: Array<string> = []
	let before: number | undefined
	const onStep = ({ overlay, profiles }: BrowserState, now: number) => {
		states.push(
			`${profiles.length} ${overlay?._tag ?? "-"} ${before === undefined ? "" : now - before}`.trim(),
		)
		before = now
	}
	await runModel(run, {
		onStep,
		...(diskLatency !== undefined && { diskLatency }),
		...(afterAnswer !== undefined && { afterAnswer }),
	})
	return states
}

it.each([
	[undefined, undefined],
	[1, undefined],
	[40, undefined],
	// A busy machine: the disk answers at once, and the browser's fibers take a while to go on.
	[undefined, 10],
])(
	"ends New Profile's step with its files read (disk latency %s ms, browser busy %s ms after each answer)",
	async (latency, afterAnswer) => {
		expect(await statesOf(NEW_PROFILE, latency, afterAnswer)).toEqual([
			"1 -",
			"1 - 64",
			"2 Palette 64",
			"2 Palette 64",
			"2 Palette 64",
		])
	},
)

/** ⌃⇥'s panel comes a moment after the keys: Escape in between closes what was open, and the panel still comes. */
const ESCAPE_BEFORE_SWITCHER: Run = {
	flush: "last",
	steps: [
		{ _tag: "PageLink", host: "example.org", disposition: "BackgroundTab" },
		{ _tag: "OpenSiteControls", anchor: "Button" },
		{ _tag: "Shortcut", key: "⌃⇥" },
		{ _tag: "DragSidebar", width: 700, hide: false },
		{ _tag: "OpenTab", host: "example.org", zone: "Pinned", activate: false },
		{ _tag: "Escape" },
	],
}

it("does not take the tab switcher on its way for an overlay Escape left open", async () => {
	const overlays: Array<string> = []
	await runModel(ESCAPE_BEFORE_SWITCHER, {
		onStep: ({ overlay }) => overlays.push(overlay?._tag ?? "-"),
	})
	expect(overlays.slice(-2)).toEqual(["SiteControls", "TabSwitcher"])
})

/** Tab on the palette's empty field narrows it to the actions, and Escape leaves that before it closes the palette. */
const ESCAPE_IN_SCOPE: Run = {
	flush: "queued",
	steps: [
		{ _tag: "NewProfile" },
		{ _tag: "KeyUi", doc: "Overlay", key: "Tab", shift: false, meta: false },
		{ _tag: "Escape" },
		{ _tag: "Escape" },
	],
}

it("has Escape leave the palette's scope first, then close it", async () => {
	const overlays: Array<string> = []
	await runModel(ESCAPE_IN_SCOPE, { onStep: ({ overlay }) => overlays.push(overlay?._tag ?? "-") })
	expect(overlays).toEqual(["Palette", "Palette", "Palette", "-"])
})
