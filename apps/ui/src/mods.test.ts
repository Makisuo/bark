import {
	modProblem,
	parseMod,
	ProfileId,
	ONE_PASSWORD_MOD,
	type BrowserState,
	type ShellCommand,
} from "@bark/protocol"
import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { styled } from "@bark/mod-ui/style"
import { kit } from "../../../packages/mod-ui/src/kit.ts"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { Effect, Layer, Result, Schema } from "effect"
import { expect, it } from "vitest"
import { SendShellCommand } from "./SendShellCommand.ts"
import { PaletteNoDeps } from "./Palette.ts"
import { SettingsNoDeps } from "./Settings.ts"
import { WaitForExit } from "./overlay-exit.ts"
import { tesseraTestHost } from "./tessera/test-host.ts"
import { testBrowser, TestHtmlHost, testShell } from "./test-shell.ts"
import { catalog, searchStore, storeManifest } from "./mods/store.ts"
import weather from "./mods/weather.json"

const paletteLayer = (sent: Array<ShellCommand>) =>
	Layer.mergeAll(
		tesseraTestHost().pipe(Layer.provideMerge(TestHtmlHost)),
		WaitForExit.layer,
		SendShellCommand.layer,
	).pipe(Layer.provideMerge(testShell(sent)))

const settingsLayer = (sent: Array<ShellCommand>) =>
	Layer.mergeAll(
		tesseraTestHost().pipe(Layer.provideMerge(TestHtmlHost)),
		WaitForExit.layer,
		SendShellCommand.layer,
	).pipe(Layer.provideMerge(testShell(sent)))

it("reviews a starter before installation, toggles it, then asks before removing it", () => {
	const sent: Array<ShellCommand> = []
	return Effect.gen(function* () {
		const root = yield* TestHost.mount(SettingsNoDeps, {})
		const state: BrowserState = { ...testBrowser, overlay: { _tag: "Settings", section: "Extensions" } }
		root.send({ _tag: "ChangedBrowserState", state })
		yield* TestHost.settle
		const press = (name: string) => {
			Locator.fire(root.get(HtmlLocator.role("button", { name })), "click")
			return TestHost.settle
		}
		yield* press("Rome weather")
		expect(root.text()).toContain("api.open-meteo.com every 30 min")
		expect(sent).toEqual([])
		yield* press("Add mod")
		const save = sent[0]
		const profile = state.activeProfileId
		expect(save).toEqual({ _tag: "SaveMod", profile, manifest: weather })
		if (save?._tag !== "SaveMod") return
		const mod = { manifest: save.manifest, rows: [], status: "Loading" as const, enabled: true }
		root.send({ _tag: "ChangedBrowserState", state: { ...state, mods: [mod] } })
		yield* TestHost.settle
		Locator.fire(root.get(HtmlLocator.role("switch", { name: "Enable Rome weather" })), "click")
		yield* TestHost.settle
		expect(sent[1]).toEqual({ _tag: "SetModEnabled", profile, id: weather.id, enabled: false })
		yield* press("Remove Rome weather")
		expect(sent).toHaveLength(2)
		yield* press("Remove")
		expect(sent[2]).toEqual({ _tag: "RemoveMod", profile, id: weather.id })
	}).pipe(Effect.scoped, Effect.provide(settingsLayer(sent)), Effect.runPromise)
})

it("offers the Commands switch for a mod with URL shortcuts and no UI bundle", () => {
	const sent: Array<ShellCommand> = []
	return Effect.gen(function* () {
		const root = yield* TestHost.mount(SettingsNoDeps, {})
		const manifest = storeManifest("news.hacker", "")
		if (!manifest) throw new Error("Missing news mod")
		const state: BrowserState = {
			...testBrowser,
			overlay: { _tag: "Settings", section: "Extensions" },
			mods: [{ manifest, enabled: true, rows: [], status: "Ready" }],
		}
		root.send({ _tag: "ChangedBrowserState", state })
		yield* TestHost.settle
		Locator.fire(root.get(HtmlLocator.role("radio", { name: "Installed · 1" })), "click")
		yield* TestHost.settle
		Locator.fire(root.get(HtmlLocator.role("button", { name: "Commands for Hacker News" })), "click")
		yield* TestHost.settle
		expect(sent).toEqual([
			{
				_tag: "SetModSurface",
				profile: state.activeProfileId,
				id: manifest.id,
				surface: "commands",
				visible: false,
			},
		])
	}).pipe(Effect.scoped, Effect.provide(settingsLayer(sent)), Effect.runPromise)
})

it("composes typed controls with custom markup and keeps their accessible state in sync", () => {
	const Message = UiSchema.TaggedEnum({ Toggled: {} })
	const Example = Html.component({
		name: "WidgetTest",
		model: Schema.Struct({ done: Schema.Boolean }),
		message: Message,
	}).make({
		init: () => ({ done: false }),
		update: { Toggled: ($) => $.evolve({ done: !$.model.done }) },
		view: (h, { done }) => {
			const ui = kit(h)
			return ui.card.children(
				ui.stack.children(
					h.output.children(done ? "Done" : "Pending"),
					ui.progress("Complete", done ? 1.5 : -1),
					ui.toggle("Finished", done, Message.Toggled()),
					styled(ui.primary, { font: "label", height: 32 })
						.on("click", Message.Toggled())
						.children("Change"),
				),
			)
		},
	})
	return Effect.gen(function* () {
		const root = yield* TestHost.mount(Example, {})
		yield* TestHost.settle
		expect(root.query(Locator.attr("aria-valuenow", "0"))).toBeDefined()
		expect(
			root.get(Locator.attr("bark-style", JSON.stringify({ font: "label", height: 32 }))),
		).toBeDefined()
		Locator.fire(root.get(HtmlLocator.role("switch", { name: "Finished" })), "click")
		yield* TestHost.settle
		expect(root.text()).toContain("Done")
		expect(root.query(Locator.attr("aria-checked", "true"))).toBeDefined()
		expect(root.query(Locator.attr("aria-valuenow", "100"))).toBeDefined()
		Locator.fire(root.get(HtmlLocator.role("button", { name: "Change" })), "click")
		yield* TestHost.settle
		expect(root.text()).toContain("Pending")
	}).pipe(Effect.scoped, Effect.provide(Layer.merge(TestHost.layer(), TestHtmlHost)), Effect.runPromise)
})

it("discloses widget code before installing the bundled Effect UI example", () => {
	const sent: Array<ShellCommand> = []
	return Effect.gen(function* () {
		const root = yield* TestHost.mount(SettingsNoDeps, {})
		const state: BrowserState = { ...testBrowser, overlay: { _tag: "Settings", section: "Extensions" } }
		root.send({ _tag: "ChangedBrowserState", state })
		yield* TestHost.settle
		Locator.fire(root.get(HtmlLocator.role("button", { name: "Focus tracker" })), "click")
		yield* TestHost.settle
		expect(root.text()).toContain("Runs isolated Effect UI")
		expect(root.text()).toContain("Saves data in this profile")
		expect(root.text()).toContain("Little Arc")
		expect(root.text()).toContain("Palette and pop-out windows")
		expect(sent).toEqual([])
		Locator.fire(root.get(HtmlLocator.role("button", { name: "Add mod" })), "click")
		yield* TestHost.settle
		const manifest = storeManifest("bark.focus", "")
		expect(manifest?.ui?.source).toContain("Mod.view(Focus,")
		expect(sent).toEqual([{ _tag: "SaveMod", profile: state.activeProfileId, manifest }])
	}).pipe(Effect.scoped, Effect.provide(settingsLayer(sent)), Effect.runPromise)
})

it("opens a named command, detaches it, and restores the palette query on Back", () => {
	const sent: Array<ShellCommand> = []
	return Effect.gen(function* () {
		const root = yield* TestHost.mount(PaletteNoDeps, {})
		const manifest = storeManifest("bark.focus", "")
		if (!manifest) throw new Error("Missing focus mod")
		const state: BrowserState = {
			...testBrowser,
			mods: [{ manifest, enabled: true, rows: [], status: "Ready" }],
			overlay: { _tag: "Palette", mode: "NewTab" },
		}
		root.send({ _tag: "ChangedBrowserState", state, now: 0 })
		yield* TestHost.settle
		expect(root.text()).toContain(manifest.name)
		root.send({ _tag: "ChangedQuery", value: "pomodoro", rev: 1, edit: 0, inserting: true })
		yield* TestHost.settle
		expect(root.text()).toContain("Track focus sessions")
		root.send({ _tag: "ClickedResult", index: 1 })
		yield* TestHost.settle
		const mod = { id: manifest.id, command: "sessions" }
		const open = { _tag: "OpenModCommand", profile: state.activeProfileId, ...mod }
		expect(sent).toEqual([{ ...open, detach: false }])
		root.send({
			_tag: "ChangedBrowserState",
			state: { ...state, overlay: { _tag: "Palette", mode: "NewTab", mod } },
			now: 0,
		})
		yield* TestHost.settle
		Locator.fire(root.get(HtmlLocator.role("button", { name: "Pop out command" })), "click")
		yield* TestHost.settle
		expect(sent[1]).toEqual({ ...open, detach: true })
		Locator.fire(root.get(HtmlLocator.role("button", { name: "Back to commands" })), "click")
		yield* TestHost.settle
		expect(sent[2]).toEqual({ _tag: "BackModCommand" })
		root.send({ _tag: "ChangedBrowserState", state, now: 0 })
		yield* TestHost.settle
		expect(root.model()?.query.text).toBe("pomodoro")
	}).pipe(Effect.scoped, Effect.provide(paletteLayer(sent)), Effect.runPromise)
})

it("keeps installing and opening the official extension separate from adding its mod", () => {
	const sent: Array<ShellCommand> = []
	return Effect.gen(function* () {
		const root = yield* TestHost.mount(SettingsNoDeps, {})
		const state: BrowserState = { ...testBrowser, overlay: { _tag: "Settings", section: "Extensions" } }
		const profile = state.activeProfileId
		const press = (name: string) => {
			Locator.fire(root.get(HtmlLocator.role("button", { name })), "click")
			return TestHost.settle
		}
		root.send({ _tag: "ChangedBrowserState", state })
		yield* TestHost.settle
		Locator.fire(root.get(HtmlLocator.role("radio", { name: "Chrome" })), "click")
		yield* TestHost.settle
		yield* press("Add shortcut…")
		expect(root.text()).toContain("The official extension handles sign-in and autofill")
		yield* press("Add mod")
		expect(sent).toEqual([{ _tag: "SaveMod", profile, manifest: ONE_PASSWORD_MOD }])
		const mod = { manifest: ONE_PASSWORD_MOD, enabled: true, status: "Ready" as const, rows: [] }
		const request = { _tag: "UseModProvider", id: ONE_PASSWORD_MOD.id, profile }
		root.send({
			_tag: "ChangedBrowserState",
			state: { ...state, mods: [{ ...mod, providerState: "Missing" }] },
		})
		yield* TestHost.settle
		yield* press("Install…")
		expect(sent[1]).toEqual({ ...request, action: "Install" })
		root.send({
			_tag: "ChangedBrowserState",
			state: {
				...state,
				mods: [{ ...mod, providerState: "Installed", providerVersion: "8.12.48.25" }],
			},
		})
		yield* TestHost.settle
		expect(root.text()).toContain("Extension 8.12.48.25")
		yield* press("Open")
		expect(sent[2]).toEqual({ ...request, action: "Open" })
	}).pipe(Effect.scoped, Effect.provide(settingsLayer(sent)), Effect.runPromise)
})

it("ships unique, valid Bark-only listings and searches across names and capabilities", () => {
	const ids = catalog.map(({ manifest }) => manifest.id)
	expect(new Set(ids).size).toBe(catalog.length)
	for (const { manifest } of catalog) {
		expect(manifest.provider).toBeUndefined()
		expect(Result.getOrThrow(parseMod(JSON.stringify(manifest)))).toEqual(manifest)
		expect(modProblem(manifest)).toBeNull()
	}
	expect(searchStore("  pDf  print ").map((entry) => entry.manifest.id)).toEqual(["bark.print"])
	expect(searchStore("sidebar").map((entry) => entry.manifest.id)).toContain("news.hacker")
	expect(searchStore("1Password")).toEqual([])
})

it("applies a site choice to one copy and rejects invalid or shared scopes", () => {
	const one = storeManifest("bark.read", "WWW.Example.NET")
	expect(one?.content?.host).toBe("example.net")
	expect(storeManifest("bark.read", "another.com")?.content?.host).toBe("another.com")
	expect(one?.content?.host).toBe("example.net")
	for (const site of ["", "com", "github.io", "example.com/path", "*.example.com", "https://example.com"]) {
		const manifest = storeManifest("bark.files", site)
		expect(manifest && modProblem(manifest)).toBeTruthy()
	}
	expect(storeManifest("not-listed", "example.com")).toBeUndefined()
})

it("rechecks a listing after another installer adds it and clears the review on profile changes", () => {
	const sent: Array<ShellCommand> = []
	return Effect.gen(function* () {
		const root = yield* TestHost.mount(SettingsNoDeps, {})
		const state: BrowserState = { ...testBrowser, overlay: { _tag: "Settings", section: "Extensions" } }
		const id = "bark.files"
		const name = storeManifest(id, "")?.name ?? ""
		const host = (value: string) => {
			Locator.fire(root.get(Locator.attr("aria-label", "Site domain")), "input", {
				value,
				composing: false,
				checked: false,
				files: [],
			})
			return TestHost.settle
		}
		const install = () => {
			Locator.fire(root.get(HtmlLocator.role("button", { name: /^(Add mod|Installed)$/ })), "click")
			return TestHost.settle
		}
		root.send({ _tag: "ChangedBrowserState", state })
		yield* TestHost.settle
		Locator.fire(root.get(HtmlLocator.role("button", { name })), "click")
		yield* TestHost.settle
		yield* host("co.uk")
		yield* install()
		expect(root.text()).toContain("Use a site like example.com")
		yield* host("example.net")
		expect(root.text()).toContain("Runs JavaScript on example.net and subdomains")
		const manifest = storeManifest(id, "example.net")
		if (!manifest) throw new Error("Missing file listing")
		root.send({
			_tag: "ChangedBrowserState",
			state: { ...state, mods: [{ manifest, enabled: false, rows: [], status: "Ready" }] },
		})
		yield* TestHost.settle
		yield* install()
		const other = ProfileId.make("other")
		root.send({
			_tag: "ChangedBrowserState",
			state: {
				...state,
				activeProfileId: other,
				profiles: state.profiles.map((p) => ({ ...p, id: other })),
			},
		})
		yield* TestHost.settle
		expect(root.text()).toContain("Made for Bark")
		expect(root.text()).not.toContain("example.net")
		expect(sent).toEqual([])
	}).pipe(Effect.scoped, Effect.provide(settingsLayer(sent)), Effect.runPromise)
})

it("keeps the catalog out of the private profile", () => {
	const sent: Array<ShellCommand> = []
	return Effect.gen(function* () {
		const root = yield* TestHost.mount(SettingsNoDeps, {})
		const state: BrowserState = {
			...testBrowser,
			profiles: testBrowser.profiles.map((p) => ({ ...p, private: true })),
			overlay: { _tag: "Settings", section: "Extensions" },
		}
		root.send({ _tag: "ChangedBrowserState", state })
		yield* TestHost.settle
		expect(root.text()).not.toContain("Bark Store")
		expect(root.text()).not.toContain("Custom mod")
		expect(root.text()).toContain("Chrome Web Store")
	}).pipe(Effect.scoped, Effect.provide(settingsLayer(sent)), Effect.runPromise)
})
