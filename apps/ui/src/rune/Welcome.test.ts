import { waitFor } from "./wait-for.ts"
import { INTRO_BEATS } from "../introBeats.ts"
import { expect, it, vi } from "vitest"
import { testBrowser } from "../test-shell.ts"
import type { Patch } from "./Host.ts"
import { documentFixture } from "./fixture.ts"
import { welcomeGeometry } from "./Welcome.ts"

const projected = (patches: readonly string[]) => {
	const items = new Map<number, Patch["put"][number]>()
	for (const line of patches) {
		const patch: Patch = JSON.parse(line)
		for (const id of patch.drop) items.delete(id)
		for (const item of patch.put) items.set(item.id, item)
	}
	return items
}
/** The first part of a kind inside `root`, in document order. */
const part = (
	items: ReturnType<typeof projected>,
	root: number,
	name: string,
): Patch["put"][number] | undefined => {
	const item = items.get(root)
	if (!item) return undefined
	if (item.attrs.class?.split(" ").includes(name)) return item
	for (const child of item.children) {
		const found = part(items, child, name)
		if (found) return found
	}
	return undefined
}
const onboarding = {
	...testBrowser,
	overlay: { _tag: "Intro" as const, onboarding: true },
	arcImport: { _tag: "NotFound" as const },
	chromiumImport: {
		_tag: "Ready" as const,
		profiles: [
			{
				id: "work",
				name: "Work",
				browser: "Chrome" as const,
				bookmarks: 3,
				bookmarksProblem: null,
				icon: null,
				history: true,
			},
		],
	},
}
const sounds = (controls: readonly string[]) =>
	controls
		.map((line) => JSON.parse(line))
		.filter((cmd) => cmd.action === "introSound")
		.map((cmd) => cmd.data)

it.each(["onboarding", "reveal"])("clears the intro when the palette interrupts %s", async (stage) => {
	const { doc, patches, state, controls } = documentFixture("view=overlay", {
		...testBrowser,
		overlay: { _tag: "Intro", onboarding: true },
	})
	const intro = () =>
		patches
			.flatMap((line) => {
				const patch: Patch = JSON.parse(line)
				return patch.put
			})
			.findLast((item) => item.attrs.phase)
	const mask = () =>
		controls.map((line) => JSON.parse(line)).findLast((cmd) => cmd.action === "introPhase")?.data
	try {
		await waitFor(() => expect(doc.introPhase()).toBe("Covering"))
		doc.input({ kind: "keydown", value: "Escape", id: 0 })
		await waitFor(() => expect(doc.find("Get Started")).toBeDefined())
		if (stage === "reveal") {
			state(testBrowser)
			await waitFor(() => expect(mask()).toBe("Opening"))
		}
		state({ ...testBrowser, overlay: { _tag: "Palette", mode: "NewTab" } })
		await waitFor(() => {
			expect(doc.find("Search or enter URL")).toBeDefined()
			expect(mask()).toBe("")
			expect(intro()?.attrs.hidden).toBe("1")
		})
		// Dismiss before the old intro's exit timer fires. It must not reappear.
		state(testBrowser)
		await waitFor(() => expect(doc.find("Search or enter URL")).toBeUndefined())
		expect(intro()?.attrs.hidden).toBe("1")
	} finally {
		doc.dispose()
	}
})

it("keeps the form centred within its panel and gives narrow windows the full width", () => {
	expect(welcomeGeometry(1440, 900)).toEqual({ panel: 720, logo: 56, content: 416, room: 740 })
	expect(welcomeGeometry(800, 600).panel).toBe(414)
	expect(welcomeGeometry(400, 500)).toEqual({ panel: 400, logo: 36, content: 352, room: 400 })
})

it("drains a row that is left behind, and presses the main button for Return on it", async () => {
	const { doc, commands, patches } = documentFixture("view=overlay", onboarding)
	const row = () => {
		const items = projected(patches)
		const id = doc.find("History")!
		return {
			row: items.get(id)?.attrs,
			tick: part(items, id, "ob-tick")?.attrs,
			swatch: part(items, id, "ob-part-swatch")?.attrs,
		}
	}
	try {
		await waitFor(() => expect(doc.introPhase()).toBe("Covering"))
		doc.input({ kind: "keydown", value: "Escape", id: 0 })
		await waitFor(() => expect(doc.find("Get Started")).toBeDefined())
		doc.input({ kind: "click", id: doc.find("Get Started")! })
		await waitFor(() => expect(doc.find("History")).toBeDefined())
		const kept = row()
		expect(kept.row).toMatchObject({ checked: "1", opacity: "1", radius: "16", minHeight: "60" })
		expect(kept.tick).toMatchObject({ fill: "#1c1c1e", checked: "1" })
		expect(kept.tick?.ring).toBeUndefined()
		doc.input({ kind: "click", id: doc.find("History")! })
		await waitFor(() => expect(row().row?.checked).toBe("0"))
		const left = row()
		expect(left.row?.opacity).toBe("0.9")
		// An empty ring where the tick was, and the swatch's colour gone to grey.
		expect(left.tick).toMatchObject({ fill: "#00000000", ring: "#1c1c1e4d", ringWidth: "1.5" })
		expect(left.swatch?.wash).not.toBe(kept.swatch?.wash)
		// Return goes on with what is picked, wherever the keyboard is. It does not tick the row again.
		doc.input({ kind: "keydown", value: "Enter", id: doc.find("History")! })
		await waitFor(() =>
			expect(commands).toContainEqual({
				_tag: "ImportFromChromium",
				selection: { profileId: "work", bookmarks: true, history: false },
			}),
		)
	} finally {
		doc.dispose()
	}
})

it("lays out the privacy link, full-width actions and theme choices", async () => {
	const { doc, commands, patches } = documentFixture("view=overlay", onboarding)
	const all = () => [...projected(patches).values()]
	const classed = (name: string) => all().find((item) => item.attrs.class?.split(" ").includes(name))
	const textOf = (name: string) => projected(patches).get(classed(name)?.children[0] ?? -1)?.attrs
	try {
		await waitFor(() => expect(doc.introPhase()).toBe("Covering"))
		doc.input({ kind: "keydown", value: "Escape", id: 0 })
		await waitFor(() => expect(doc.find("Get Started")).toBeDefined())
		// Each part of a step comes in after the one before. `rise` is the main window's, for a margin.
		expect(classed("ob-title")?.attrs).toMatchObject({ stagger: "0", width: "416" })
		expect(classed("ob-detail")?.attrs.stagger).toBe("1")
		expect(all().some((item) => item.attrs.rise !== undefined)).toBe(false)
		// `text-wrap: balance` on the title, `pretty` on the line under it.
		expect(textOf("ob-title")?.balance).toBe("416")
		expect(textOf("ob-detail")?.pretty).toBe("wrap")
		// The note is one paragraph, and the link among its words presses the link's own part.
		const link = doc.find("What Bark shares")!
		const note = all().find((item) => item.attrs.words !== undefined)
		const runs: ReadonlyArray<readonly [string, boolean | number]> = JSON.parse(note?.attrs.words ?? "[]")
		expect(runs.find(([words]) => words === "What Bark shares")?.[1]).toBe(link)
		expect(projected(patches).get(link)?.attrs.hidden).toBeUndefined()
		doc.input({ kind: "click", id: link })
		await waitFor(() => expect(commands).toContainEqual({ _tag: "ShowPrivacyPolicy" }))
		expect(commands.some((command) => command._tag === "SetUsageSharing")).toBe(false)
		// `.ob-button:hover` tints it. `:active` only makes it smaller, so a press adds no tint.
		const button = projected(patches).get(doc.find("Get Started")!)?.attrs
		expect(button?.hover).toBeDefined()
		expect(button?.press).toBeUndefined()
		doc.input({ kind: "click", id: doc.find("Get Started")! })
		await waitFor(() => expect(doc.find("Not Now")).toBeDefined())
		doc.input({ kind: "click", id: doc.find("Not Now")! })
		// The swatches wrap as the web's flex row does, and one grows under the pointer.
		await waitFor(() =>
			expect(classed("ob-swatches")?.attrs).toMatchObject({ flexWrap: "1", width: "416" }),
		)
		expect(classed("ob-swatch")?.attrs).toMatchObject({
			width: "64",
			height: "52",
			radius: "14",
			corners: "round",
			hoverScale: "1.03",
			swatchEdge: "#1c1c1e20",
		})
		expect(classed("ob-swatch")?.attrs.ring).toBeUndefined()
		expect(classed("ob-detail")?.attrs.width).toBe("240")
		doc.resize({ width: 780, height: 530 })
		await waitFor(() => expect(classed("ob-swatches")?.attrs).toMatchObject({ gap: "4", width: "366" }))
		const choices = all().filter((item) => item.attrs.class === "ob-swatch")
		expect(choices.filter((item) => item.attrs.picked)).toHaveLength(1)
		for (const choice of choices)
			expect(choice.attrs).toMatchObject({ width: "57", height: "44", radius: "12" })
	} finally {
		doc.dispose()
	}
})

it("recolours setup in place without replaying the entrance when picking a theme", async () => {
	const initial = { ...onboarding, chromiumImport: { _tag: "Ready" as const, profiles: [] } }
	const { doc, patches, commands, state } = documentFixture("view=overlay", initial)
	const find = (name: string) =>
		[...projected(patches).values()].find((item) => item.attrs.class?.split(" ").includes(name))!
	const colors = () => ({
		paper: find("ob-layer").attrs.fill,
		action: find("primary").attrs.fill,
		chrome: find("ob-window").attrs.fill,
		ribbon: find("intro").attrs.ribbonStart,
		mark: find("intro").attrs.markInk,
	})
	try {
		await waitFor(() => expect(doc.introPhase()).toBe("Covering"))
		doc.input({ kind: "keydown", value: "Escape", id: 0 })
		await waitFor(() => expect(doc.find("Get Started")).toBeDefined())
		doc.input({ kind: "click", id: doc.find("Get Started")! })
		await waitFor(() => expect(doc.find("Mint")).toBeDefined())
		const step = find("ob-step").id
		const label = find("ob-theme-name").children[0]!
		const original = colors()
		let previous = original
		for (const name of ["Mint", "Poppy", "Midnight", "Bark"]) {
			const theme = initial.themes.find((t) => t.name === name)!
			const id = doc.find(name)!
			doc.input({ kind: "click", id })
			await waitFor(() => expect(commands).toContainEqual({ _tag: "SelectTheme", id: theme.id }))
			state({ ...initial, themeId: theme.id })
			await waitFor(() => expect(projected(patches).get(id)?.attrs.picked).toBeDefined())
			expect(find("ob-step").id).toBe(step)
			const items = projected(patches)
			expect(items.get(label)?.text).toBe(name)
			const selected = [...items.values()].filter((i) => i.attrs.picked)
			expect(selected.map((i) => i.id)).toEqual([id])
			expect(find("ob-window").attrs.scheme).toEqual(name === "Midnight" ? "dark" : "light")
			const next = colors()
			for (const key of Object.keys(next) as Array<keyof typeof next>)
				expect(next[key], key).not.toEqual(previous[key])
			previous = next
		}
		expect(colors()).toEqual(original)
	} finally {
		doc.dispose()
	}
})

/** Rune plays a step's entrance whenever its part is a new one, so what changes on a step keeps its part. */
const setup = async (initial: Parameters<typeof documentFixture>[1]) => {
	const fixture = documentFixture("view=overlay", initial)
	const { doc, patches } = fixture
	const items = () => projected(patches)
	const find = (name: string) =>
		[...items().values()].find((item) => item.attrs.class?.split(" ").includes(name))!
	await waitFor(() => expect(doc.introPhase()).toBe("Covering"))
	doc.input({ kind: "keydown", value: "Escape", id: 0 })
	await waitFor(() => expect(doc.find("Get Started")).toBeDefined())
	const click = (name: string) => doc.input({ kind: "click", id: doc.find(name)! })
	return { ...fixture, items, find, click }
}

it("turns the usage switch in place without replaying the welcome's entrance", async () => {
	const { doc, items, find, click } = await setup(onboarding)
	try {
		const step = find("ob-step").id
		const row = doc.find("Share anonymous usage")!
		const drawn = () => ({ row: items().get(row)?.attrs.checked, tick: find("ob-tick").attrs.checked })
		const first = drawn().row
		const other = first === "1" ? "0" : "1"
		for (const checked of [other, first]) {
			click("Share anonymous usage")
			await waitFor(() => expect(drawn()).toEqual({ row: checked, tick: checked }))
			expect(find("ob-step").id).toBe(step)
			expect(doc.find("Share anonymous usage")).toBe(row)
		}
		// Nor does the step come in again as it goes.
		click("Get Started")
		await waitFor(() => expect(find("ob").attrs.class).toContain("leaving"))
		expect(find("ob-step").id).toBe(step)
	} finally {
		doc.dispose()
	}
})

it("ticks rows and picks profiles in place without replaying the step's entrance", async () => {
	const profile = { name: "Work", bookmarksProblem: null, history: true, icon: null }
	const { doc, items, find, click } = await setup({
		...onboarding,
		chromiumImport: {
			_tag: "Ready",
			profiles: [
				{ ...profile, id: "chrome", browser: "Chrome", bookmarks: 3 },
				{ ...profile, id: "edge", browser: "Edge", bookmarks: 5 },
				{ ...profile, id: "brave", browser: "Brave", bookmarks: 0 },
			],
		},
	})
	const row = (name: string) => {
		const id = doc.find(name)!
		const at = (part_: string) => part(items(), id, part_)?.attrs
		return {
			checked: items().get(id)?.attrs.checked,
			tick: at("ob-tick")?.checked,
			letter: at("ob-tile-letter")?.color,
		}
	}
	try {
		click("Get Started")
		await waitFor(() => expect(doc.find("History")).toBeDefined())
		const step = find("ob-step").id
		const history = doc.find("History")!
		const action = find("primary").id
		const label = () => items().get(action)?.attrs.label
		const everything = label()

		click("History")
		await waitFor(() => expect(row("History")).toMatchObject({ checked: "0", tick: "0" }))
		expect(doc.find("History")).toBe(history)
		expect(label()).not.toBe(everything)
		// With nothing left to bring, the main button is off, and on again with the next tick.
		click("Bookmarks")
		await waitFor(() => expect(items().get(action)?.attrs.disabled).toBe("1"))
		click("Bookmarks")
		click("History")
		await waitFor(() => expect(label()).toBe(everything))
		expect(items().get(action)?.attrs.disabled).toBeUndefined()

		// The profile left behind drains, its letter too, as the picked one fills.
		const [chrome, edge] = [row("Chrome"), row("Edge")]
		expect(chrome.letter).not.toBe(edge.letter)
		const picked = doc.find("Edge")
		click("Edge")
		await waitFor(() => expect(row("Edge")).toEqual(chrome))
		expect(doc.find("Edge")).toBe(picked)
		expect(row("Chrome")).toEqual(edge)
		expect(find("ob-step").id).toBe(step)

		// One with no bookmarks has a row fewer, and the step is still the one that came in.
		click("Brave")
		await waitFor(() => expect(doc.find("Bookmarks")).toBeUndefined())
		expect(row("Brave")).toEqual(chrome)
		expect(find("ob-step").id).toBe(step)
	} finally {
		doc.dispose()
	}
})

it("moves the import's bar along without replaying the step's entrance", async () => {
	const importing = (step: "Tabs" | "Cookies", finished: number) => ({
		...onboarding,
		arcImport: { _tag: "Importing" as const, step, finished, total: 10 },
	})
	const { doc, items, find, click, state } = await setup(importing("Tabs", 1))
	try {
		click("Get Started")
		await waitFor(() => expect(find("ob-bar-fill")).toBeDefined())
		const step = find("ob-step").id
		const bar = find("ob-bar-fill").id
		state(importing("Tabs", 5))
		await waitFor(() => expect(items().get(bar)?.attrs.fraction).toBe("0.5"))
		expect(find("ob-step").id).toBe(step)
		// The Keychain's note comes in under the bar, which carries on from where it was.
		state(importing("Cookies", 7))
		await waitFor(() => expect(find("ob-note")).toBeDefined())
		expect(items().get(bar)?.attrs.fraction).toBe("0.7")
		expect(find("ob-step").id).toBe(step)
	} finally {
		doc.dispose()
	}
})

it("hides the preview on narrow screens while preserving the privacy note and theme name", async () => {
	const { doc, patches } = documentFixture("view=overlay", {
		...onboarding,
		chromiumImport: { _tag: "Ready", profiles: [] },
	})
	const shown = (name: string) => {
		const items = projected(patches)
		const root = [...items.values()].find((item) => item.attrs.phase !== undefined)
		return root && part(items, root.id, name)?.attrs
	}
	try {
		await waitFor(() => expect(doc.introPhase()).toBe("Covering"))
		doc.input({ kind: "keydown", value: "Escape", id: 0 })
		await waitFor(() => expect(doc.find("Get Started")).toBeDefined())
		// The welcome always says what is never shared, however little room there is.
		doc.resize({ width: 700, height: 500 })
		await waitFor(() => expect(shown("ob-title")?.size).toBe("24"))
		expect(shown("ob-note")?.hidden).toBeUndefined()
		expect(shown("ob-window")?.hidden).toBe("1")
		expect(shown("ob-tick")?.usageSwitch).toBe("1")
		doc.resize({ width: 1440, height: 900 })
		doc.input({ kind: "click", id: doc.find("Get Started")! })
		await waitFor(() => expect(shown("ob-window")).toMatchObject({ left: "828", height: "720" }))
		expect(shown("ob-window")?.hidden).toBeUndefined()
		await waitFor(() => expect(shown("ob-swatches")?.["margin-top"]).toBe("24"))
		doc.resize({ width: 1000, height: 720 })
		await waitFor(() => expect(shown("ob-window")?.left).toBe("575"))
		expect(shown("ob-theme-name")?.hidden).toBeUndefined()
		expect(shown("ob-swatches")?.["margin-top"]).toBe("16")
	} finally {
		doc.dispose()
	}
})

it("plays the sound once, at the first beat, and fades it once when the rest is skipped", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
	const { doc, controls } = documentFixture("view=overlay", onboarding)
	try {
		await waitFor(() => expect(doc.introPhase()).toBe("Covering"))
		expect(sounds(controls)).toEqual([])
		doc.coverDrawn()
		await waitFor(() => expect(doc.introPhase()).toBe("Building"))
		expect(sounds(controls)).toEqual([])
		await vi.advanceTimersByTimeAsync(INTRO_BEATS.dot * 1000)
		await waitFor(() => expect(sounds(controls)).toEqual(["play"]))
		doc.input({ kind: "keydown", value: "Escape", id: 0 })
		await waitFor(() => expect(doc.find("Get Started")).toBeDefined())
		await waitFor(() => expect(sounds(controls)).toEqual(["play", "fade"]))
		// A second key is the step's, not the build's.
		doc.input({ kind: "keydown", value: "Escape", id: 0 })
		await vi.advanceTimersByTimeAsync(50)
		expect(sounds(controls)).toEqual(["play", "fade"])
	} finally {
		doc.dispose()
		vi.useRealTimers()
	}
})

it("stays silent when the build is skipped before its first beat", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
	const { doc, controls, patches } = documentFixture("view=overlay", onboarding)
	try {
		await waitFor(() => expect(doc.introPhase()).toBe("Covering"))
		doc.coverDrawn()
		await waitFor(() => expect(doc.introPhase()).toBe("Building"))
		// A press anywhere on the cover, as Rune reports it.
		const cover = [...projected(patches).values()].find((item) => item.attrs.phase !== undefined)
		expect(doc.input({ kind: "pointerdown", id: cover!.id })).toBe(true)
		await waitFor(() => expect(doc.find("Get Started")).toBeDefined())
		await vi.advanceTimersByTimeAsync(450)
		expect(sounds(controls)).not.toContain("play")
	} finally {
		doc.dispose()
		vi.useRealTimers()
	}
})

it.each(["click", "Enter", " "])("waits at the invitation and opens setup with %s", async (input) => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
	const { doc, controls, commands } = documentFixture("view=overlay", onboarding)
	try {
		await waitFor(() => expect(doc.introPhase()).toBe("Covering"))
		doc.coverDrawn()
		await waitFor(() => expect(doc.introPhase()).toBe("Building"))
		await vi.advanceTimersByTimeAsync(INTRO_BEATS.invitation * 1000)
		await waitFor(() => expect(doc.introPhase()).toBe("Invitation"))
		expect(
			controls
				.map((line) => JSON.parse(line))
				.filter((c) => c.action === "introPhase")
				.at(-1),
		).toMatchObject({ data: "Invitation", onboarding: true })
		await vi.advanceTimersByTimeAsync(5000)
		expect(doc.find("Get Started")).toBeUndefined()
		const arrow = doc.find("Continue to setup")
		expect(arrow).toBeDefined()
		if (input === "click") doc.input({ kind: "click", id: arrow! })
		else doc.input({ kind: "keydown", value: input, id: 0 })
		await waitFor(() => expect(doc.find("Get Started")).toBeDefined())
		expect(sounds(controls)).toEqual(["play", "fade"])
		expect(commands.some((c) => c._tag === "SetUsageSharing")).toBe(false)
	} finally {
		doc.dispose()
		vi.useRealTimers()
	}
})

it("draws each browser's own icon, and its first letter where there is none", async () => {
	const icon = "bark-icon://abcdef0123456789abcd"
	const profile = { name: "Work", bookmarks: 3, bookmarksProblem: null, history: true }
	const { doc, items, click } = await setup({
		...onboarding,
		chromiumImport: {
			_tag: "Ready",
			profiles: [
				{ ...profile, id: "dia", browser: "Dia", icon },
				{ ...profile, id: "firefox", browser: "Firefox", icon: null },
			],
		},
	})
	try {
		click("Get Started")
		await waitFor(() => expect(doc.find("History")).toBeDefined())
		const swatch = (name: string) => part(items(), doc.find(name)!, "ob-part-swatch")!
		const drawn = (name: string) => items().get(swatch(name).children[0]!)
		expect(drawn("Dia")).toMatchObject({ tag: "img", attrs: { src: icon, monogram: "D" } })
		expect(swatch("Dia").attrs).toMatchObject({ width: "44", "margin-left": "-4" })
		expect(swatch("Dia").attrs.wash).toBeUndefined()
		expect(drawn("Firefox")?.attrs.class).toContain("ob-tile-letter")
		expect(swatch("Firefox").attrs.wash).toBeDefined()
	} finally {
		doc.dispose()
	}
})
