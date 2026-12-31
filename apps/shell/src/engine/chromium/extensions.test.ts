import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { type ExtensionPackage, type Page, SidePanelRequest, type View } from "@bark/engine"
import { Effect, Fiber, Option, Stream } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import type { ExtensionsRequest } from "../portable/transport.ts"
import { extensionPackages } from "../../content/extension-packages.ts"
import { chromiumExtensions, declaresActiveTab, hexColor, popupOf, sidePanelOf } from "./extensions.ts"
import { extensionIdOf } from "../../content/crx.ts"
import { TAB_IDS_ID, TAB_IDS_VERSION } from "./tab-ids.ts"

const folders: Array<string> = []
const folder = () => {
	const made = mkdtempSync(join(tmpdir(), "bark-extensions-"))
	folders.push(made)
	return made
}
afterEach(() => {
	for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true })
})

/** An extension's folder as an install leaves it: `<id>/<version>` with its manifest. */
const unpacked = (
	root: string,
	id: string,
	manifest: {
		readonly name: string
		readonly version: string
		readonly side_panel?: { readonly default_path: string }
	},
) => {
	const path = join(root, id, "1_0")
	mkdirSync(path, { recursive: true })
	writeFileSync(
		join(path, "manifest.json"),
		JSON.stringify({ ...manifest, key: Buffer.from("ublock").toString("base64") }),
	)
	return path
}

/** Chrome's answers to a click and to what a button shows, as `tabs.rs` encodes them. */
interface Clicked {
	readonly popup?: string
	readonly sidePanel?: boolean
}
interface Shown {
	readonly badge: string
	readonly badgeColor: string
	readonly title?: string
	readonly icon?: Readonly<Record<string, string>>
}

/**
 * Chrome behind the keeper: what it has loaded, by folder, as `extensions.rs` lists it, what its toolbar
 * did with a click (`run`) and what each button shows (`state`), as `tabs.rs` answers.
 */
const fakeChrome = (
	clicked: (extension: string) => Clicked | null = () => null,
	shown: (extension: string, page: number) => Shown | null = () => null,
) => {
	const loaded = new Map<string, { id: string; enabled: boolean }>()
	const asked: Array<ExtensionsRequest> = []
	const listed = () =>
		[...loaded].map(([path, { id, enabled }]) => ({
			id,
			name: id === TAB_IDS_ID ? "Bark tabs" : `Extension ${id.slice(0, 4)}`,
			version: "1",
			enabled,
			path,
		}))
	const request = (request: ExtensionsRequest) =>
		Effect.sync(() => {
			asked.push(request)
			if (request.action === "run") return clicked(request.extension)
			if (request.action === "state") return shown(request.extension, request.page)
			if (request.action === "load")
				loaded.set(request.path, {
					// Bark's own extension has its key's id; the others are named by their folder here.
					id: request.path.includes(TAB_IDS_ID) ? TAB_IDS_ID : basename(dirname(request.path)),
					enabled: true,
				})
			if (request.action === "remove")
				for (const [path, each] of loaded) if (each.id === request.extension) loaded.delete(path)
			return listed()
		})
	const watchers: Array<(extension: string, page: number) => void> = []
	return { request, asked, loaded, watchers }
}

const hostOf = (
	root: string,
	chrome: ReturnType<typeof fakeChrome>,
	nativeFrom: ReadonlyArray<string> = [],
) => ({
	folder: join(root, "Extensions"),
	borrowed: undefined,
	preinstall: [],
	request: chrome.request,
	createView: () => {
		throw new Error("No popup in this test")
	},
	approveInstall: () => Effect.succeed(true),
	nativeHosts: { folder: join(root, "Chromium", "NativeMessagingHosts"), from: nativeFrom },
	runFork: Effect.runFork,
	watchActions: (watch: (extension: string, page: number) => void) => {
		chrome.watchers.push(watch)
	},
})

const ublock = extensionIdOf("ublock")

/** A tab's page as the badges and clicks read it: by its id alone. */
// SAFETY: the extensions read a selected tab's id, and nothing else of it, when Chrome runs its tabs.
const tab = (id: number) => ({ id, isDestroyed: () => false }) as unknown as Page
const button = {
	id: ublock,
	anchor: { x: 0, y: 0, width: 28, height: 28 },
	alignment: "bottom right",
	menu: false,
} as const
// Wait for the operations this host actually launched, including disk cleanup.
const trackedExtensions = (
	host: ReturnType<typeof hostOf>,
	receive?: (packages: ReadonlyArray<ExtensionPackage>, removed?: string) => Effect.Effect<void>,
) => {
	const jobs: Array<Promise<unknown>> = []
	const runFork = (effect: Effect.Effect<unknown, unknown>) => {
		jobs.push(Effect.runPromise(effect))
	}
	const runtime = chromiumExtensions({ ...host, runFork })
	const { catalog, ready } = extensionPackages({ ...host, runFork }, [
		runtime,
		...(receive ? [{ ...runtime, disabled: Effect.succeed([]), reconcile: receive }] : []),
	])
	return { ready, extensions: { ...runtime, ...catalog }, settled: () => Promise.all(jobs.splice(0)) }
}

describe("chromiumExtensions", () => {
	it("asks nothing of Chrome for a profile without extensions", async () => {
		const chrome = fakeChrome()
		const { ready } = trackedExtensions(hostOf(folder(), chrome))
		await Effect.runPromise(ready)
		expect(chrome.asked).toEqual([])
	})

	it("loads the extensions Chrome lost from the profile's folder, with Bark's own unlisted", async () => {
		const root = folder()
		const chrome = fakeChrome()
		const path = unpacked(join(root, "Extensions"), ublock, { name: "uBlock Origin Lite", version: "1" })
		const { extensions, ready } = trackedExtensions(hostOf(root, chrome))
		await Effect.runPromise(ready)
		expect(chrome.asked.map((each) => each.action)).toEqual(["list", "load", "load"])
		// Bark's own extension, which finds its tabs' ids, is written beside the person's.
		const tabIds = join(root, "Extensions", TAB_IDS_ID, TAB_IDS_VERSION)
		expect(readdirSync(tabIds).toSorted()).toEqual(["content.js", "manifest.json", "worker.js"])
		expect(chrome.asked).toContainEqual({ action: "load", path: realpathSync(path) })
		expect(extensions.list().map((each) => each.id)).toEqual([ublock])
		expect(extensions.has(TAB_IDS_ID)).toBe(false)
	})

	it("shares enabled packages with matching profile paths, versions and keys until removal", async () => {
		const chrome = fakeChrome()
		const host = hostOf(folder(), chrome)
		const install = (name: string, root: string, enabled = true, key = name) => {
			const id = extensionIdOf(name)
			const path = join(root, id, "1_0")
			mkdirSync(path, { recursive: true })
			writeFileSync(
				join(path, "manifest.json"),
				JSON.stringify({ name, version: "1", key: Buffer.from(key).toString("base64") }),
			)
			chrome.loaded.set(path, { id, enabled })
			return { id, path: realpathSync(path), version: "1" }
		}
		const own = install("own", host.folder)
		install("borrowed", folder())
		install("disabled", host.folder, false)
		install("mismatch", host.folder, true, "wrong key")
		const shared: Array<ReadonlyArray<ExtensionPackage>> = []
		const { extensions, ready, settled } = trackedExtensions(host, (packages, removed) =>
			Effect.sync(() => {
				shared.push(packages)
				if (removed) expect(readdirSync(own.path)).toContain("manifest.json")
			}),
		)
		await Effect.runPromise(ready)
		expect(shared).toEqual([[own]])
		extensions.uninstall(own.id)
		await settled()
		expect(shared).toEqual([[own], []])
	})

	it("takes the native messaging hosts other browsers have for its extensions alone, and keeps its own", async () => {
		const root = folder()
		const chrome = fakeChrome()
		const other = join(root, "Chrome", "NativeMessagingHosts")
		mkdirSync(other, { recursive: true })
		const forUblock = JSON.stringify({
			name: "com.example.app",
			allowed_origins: [`chrome-extension://${ublock}/`],
		})
		const forAnother = JSON.stringify({
			name: "com.example.other",
			allowed_origins: ["chrome-extension://abc/"],
		})
		writeFileSync(join(other, "com.example.app.json"), forUblock)
		writeFileSync(join(other, "com.example.other.json"), forAnother)
		writeFileSync(join(other, "notes.txt"), "not a host")
		const own = join(root, "Chromium", "NativeMessagingHosts")
		mkdirSync(own, { recursive: true })
		writeFileSync(join(own, "com.bark.own.json"), "{}")
		// A copy taken when an extension it names was installed, which has since gone.
		writeFileSync(join(own, "com.example.other.json"), forAnother)
		unpacked(join(root, "Extensions"), ublock, { name: "uBlock Origin Lite", version: "1" })
		const { ready } = trackedExtensions(hostOf(root, chrome, [other, join(root, "Missing")]))
		await Effect.runPromise(ready)
		expect(readdirSync(own).toSorted()).toEqual(["com.bark.own.json", "com.example.app.json"])
	})

	it("replaces an older Bark extension of tab ids Chrome still has, and its files", async () => {
		const root = folder()
		const chrome = fakeChrome()
		const old = join(root, "Extensions", TAB_IDS_ID, "1_0")
		mkdirSync(old, { recursive: true })
		chrome.loaded.set(old, { id: TAB_IDS_ID, enabled: true })
		unpacked(join(root, "Extensions"), ublock, { name: "uBlock Origin Lite", version: "1" })
		const { ready } = trackedExtensions(hostOf(root, chrome))
		await Effect.runPromise(ready)
		expect(chrome.asked).toContainEqual({
			action: "load",
			path: join(root, "Extensions", TAB_IDS_ID, TAB_IDS_VERSION),
		})
		expect(readdirSync(join(root, "Extensions", TAB_IDS_ID))).toEqual([TAB_IDS_VERSION])
	})

	it("removes an extension from Chrome and its files from the folder", async () => {
		const root = folder()
		const chrome = fakeChrome()
		unpacked(join(root, "Extensions"), ublock, { name: "uBlock Origin Lite", version: "1" })
		const { extensions, ready, settled } = trackedExtensions(hostOf(root, chrome))
		await Effect.runPromise(ready)
		extensions.uninstall(ublock)
		await settled()
		expect(extensions.has(ublock)).toBe(false)
		expect(readdirSync(join(root, "Extensions"))).toEqual([TAB_IDS_ID])
	})
})

describe("chromiumExtensions with Bark's build of Chromium", () => {
	it("has Chrome run a button's click over the selected tab, and shows nothing it did not ask for", async () => {
		const root = folder()
		const chrome = fakeChrome(() => ({}))
		unpacked(join(root, "Extensions"), ublock, { name: "uBlock Origin Lite", version: "1" })
		const { extensions, ready } = trackedExtensions(hostOf(root, chrome))
		await Effect.runPromise(ready)
		extensions.tabSelected(tab(7))
		await Effect.runPromise(extensions.activate(tab(7), button))
		expect(chrome.asked).toContainEqual({ action: "run", extension: ublock, page: 7 })
	})

	it("toggles the side panel a click asks for, at the page the manifest names", async () => {
		const root = folder()
		const chrome = fakeChrome(() => ({ sidePanel: true }))
		unpacked(join(root, "Extensions"), ublock, {
			name: "Panel",
			version: "1",
			side_panel: { default_path: "/panel.html?from=bark" },
		})
		const { extensions, ready } = trackedExtensions(hostOf(root, chrome))
		await Effect.runPromise(ready)
		extensions.tabSelected(tab(7))
		const asked = await Effect.runPromise(
			Effect.gen(function* () {
				const heard = yield* extensions.sidePanels.pipe(
					Stream.take(1),
					Stream.runCollect,
					Effect.forkChild({ startImmediately: true }),
				)
				yield* extensions.activate(tab(7), button)
				return yield* Fiber.join(heard)
			}),
		)
		expect(asked).toEqual([
			SidePanelRequest.Toggle({
				extension: ublock,
				url: `chrome-extension://${ublock}/panel.html?from=bark`,
			}),
		])
	})

	it("is busy with an extension while its side panel is open, so no update takes the panel away", () => {
		let closed = false
		const page = {
			isDestroyed: () => closed,
			loadAndWait: () => Effect.void,
			run: () => Effect.succeed(true),
		}
		const runtime = chromiumExtensions({
			...hostOf(folder(), fakeChrome()),
			// SAFETY: a side panel's view is asked for its page alone, and the page for these three.
			createView: () => ({ page }) as unknown as View,
		})
		const panel = Option.getOrThrow(runtime.sidePanelView)
		expect(runtime.busy?.(ublock)).toBe(false)
		panel(`chrome-extension://${ublock}/panel.html`)
		expect(runtime.busy?.(ublock)).toBe(true)
		expect(runtime.busy?.(extensionIdOf("other"))).toBe(false)
		closed = true
		expect(runtime.busy?.(ublock)).toBe(false)
	})

	it("fails a side panel click whose manifest names no page", async () => {
		const root = folder()
		const chrome = fakeChrome(() => ({ sidePanel: true }))
		unpacked(join(root, "Extensions"), ublock, { name: "Panel", version: "1" })
		const { extensions, ready } = trackedExtensions(hostOf(root, chrome))
		await Effect.runPromise(ready)
		extensions.tabSelected(tab(7))
		const failed = await Effect.runPromise(Effect.flip(extensions.activate(tab(7), button)))
		expect(failed._tag).toBe("ScriptFailed")
	})

	it("reads each button's badge over the selected tab, and again when Chrome says it changed", async () => {
		const root = folder()
		let text = "3"
		const chrome = fakeChrome(
			() => null,
			(_extension, page) => ({ badge: page === 7 ? text : "", badgeColor: "rgba(255,0,0,1.000)" }),
		)
		unpacked(join(root, "Extensions"), ublock, { name: "uBlock Origin Lite", version: "1" })
		const { extensions, ready, settled } = trackedExtensions(hostOf(root, chrome))
		await Effect.runPromise(ready)
		extensions.tabSelected(tab(7))
		await settled()
		expect(extensions.badge?.(ublock)).toEqual({ text: "3", color: "#ff0000ff" })
		text = "12"
		for (const watch of chrome.watchers) watch(ublock, 7)
		await settled()
		expect(extensions.badge?.(ublock)).toEqual({ text: "12", color: "#ff0000ff" })
		// Another tab's change is not the selected tab's.
		text = "99"
		for (const watch of chrome.watchers) watch(ublock, 8)
		await settled()
		expect(extensions.badge?.(ublock)?.text).toBe("12")
		extensions.tabSelected(tab(8))
		await settled()
		expect(extensions.badge?.(ublock)).toBeUndefined()
	})

	it("reads the icon and the words an extension gave its button, sharpest icon first", async () => {
		const root = folder()
		let shown: Shown = {
			badge: "",
			badgeColor: "",
			title: "On",
			icon: { "1": "data:1x", "2": "data:2x" },
		}
		const chrome = fakeChrome(
			() => null,
			(_extension, page) => (page === 7 ? shown : { badge: "", badgeColor: "", title: "" }),
		)
		unpacked(join(root, "Extensions"), ublock, { name: "uBlock Origin Lite", version: "1" })
		const { extensions, ready, settled } = trackedExtensions(hostOf(root, chrome))
		await Effect.runPromise(ready)
		let changes = 0
		const hearing = Effect.runFork(
			Stream.runForEach(extensions.changes, () => Effect.sync(() => changes++)),
		)
		extensions.tabSelected(tab(7))
		await settled()
		expect(extensions.buttonFace?.(ublock)).toEqual({ icon: "data:2x", title: "On" })
		shown = { ...shown, title: "Off", icon: { "1": "data:off" } }
		for (const watch of chrome.watchers) watch(ublock, 7)
		await settled()
		expect(extensions.buttonFace?.(ublock)).toEqual({ icon: "data:off", title: "Off" })
		// A tab it set nothing for has the button as its manifest draws it.
		extensions.tabSelected(tab(8))
		await settled()
		expect(extensions.buttonFace?.(ublock)).toBeUndefined()
		await Effect.runPromise(Fiber.interrupt(hearing))
	})

	it("gives the address of an extension's options page, whichever way its manifest names it", async () => {
		const root = folder()
		const path = unpacked(join(root, "Extensions"), ublock, { name: "uBlock Origin Lite", version: "1" })
		const chrome = fakeChrome()
		const { extensions, ready } = trackedExtensions(hostOf(root, chrome))
		await Effect.runPromise(ready)
		expect(extensions.optionsPage?.(ublock)).toBeUndefined()
		const write = (options: Readonly<Record<string, unknown>>) =>
			writeFileSync(
				join(path, "manifest.json"),
				JSON.stringify({ name: "u", version: "1", ...options }),
			)
		write({ options_ui: { page: "/options.html" } })
		expect(extensions.optionsPage?.(ublock)).toBe(`chrome-extension://${ublock}/options.html`)
		write({ options_page: "old.html" })
		expect(extensions.optionsPage?.(ublock)).toBe(`chrome-extension://${ublock}/old.html`)
	})
})

describe("hexColor", () => {
	it("is Chrome's rgba() colour of a badge as the hex Rune paints", () => {
		expect(hexColor("rgba(66,133,244,1.000)")).toBe("#4285f4ff")
		expect(hexColor("rgba(0, 0, 0, 0.5)")).toBe("#00000080")
		expect(hexColor("#123456")).toBe("#123456")
		// None set: Bark's button draws its own.
		expect(hexColor("rgba(0,0,0,0.000)")).toBe("")
	})
})

describe("declaresActiveTab", () => {
	it("is whether the manifest asks for activeTab, which Chrome grants on the button's click", () => {
		expect(declaresActiveTab({ permissions: ["storage", "activeTab"] })).toBe(true)
		expect(declaresActiveTab({ permissions: ["tabs"] })).toBe(false)
		expect(declaresActiveTab({ optional_permissions: ["activeTab"] })).toBe(false)
		expect(declaresActiveTab(undefined)).toBe(false)
	})
})

describe("sidePanelOf", () => {
	const id = "a".repeat(32)
	it("is the page side_panel.default_path names, within the extension", () => {
		expect(sidePanelOf(id, { side_panel: { default_path: "ui/panel.html#tab" } })).toBe(
			`chrome-extension://${id}/ui/panel.html#tab`,
		)
	})

	it("is none for a manifest that names none, or a page outside the extension", () => {
		expect(sidePanelOf(id, { side_panel: {} })).toBeUndefined()
		expect(sidePanelOf(id, { side_panel: { default_path: "" } })).toBeUndefined()
		expect(sidePanelOf(id, { side_panel: { default_path: "https://example.com/" } })).toBeUndefined()
		expect(sidePanelOf(id, { side_panel: { default_path: "//example.com/x" } })).toBeUndefined()
		expect(sidePanelOf(id, undefined)).toBeUndefined()
	})
})

describe("popupOf", () => {
	it("is the page a toolbar button opens, of any version of the manifest", () => {
		expect(popupOf({ action: { default_popup: "/popup.html" } })).toBe("popup.html")
		expect(popupOf({ browser_action: { default_popup: "ui/menu.html" } })).toBe("ui/menu.html")
		expect(popupOf({ page_action: { default_popup: "page.html" } })).toBe("page.html")
	})

	it("is none for a button that only hears its click", () => {
		expect(popupOf({ action: {} })).toBeUndefined()
		expect(popupOf({ action: { default_popup: "" } })).toBeUndefined()
		expect(popupOf(undefined)).toBeUndefined()
	})
})
