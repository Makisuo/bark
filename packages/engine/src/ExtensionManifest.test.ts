import { describe, expect, it } from "vitest"
import {
	installWarnings,
	manifestIcon,
	manifestName,
	manifestShortcut,
	nameLocales,
} from "./ExtensionManifest.ts"

describe("installWarnings", () => {
	it("says an extension that runs everywhere can read and change everything, once", () => {
		expect(
			installWarnings({
				host_permissions: ["<all_urls>"],
				content_scripts: [{ matches: ["https://*/*"] }, { matches: ["*://*/*"] }],
			}),
		).toEqual(["Read and change all your data on all websites"])
	})

	it("lists the sites by name, as Chrome does, up to three", () => {
		expect(installWarnings({ host_permissions: ["https://github.com/*"] })).toEqual([
			"Read and change your data on github.com",
		])
		expect(
			installWarnings({
				host_permissions: ["https://github.com/*"],
				content_scripts: [{ matches: ["https://gist.github.com/*"] }],
			}),
		).toEqual(["Read and change your data on github.com and gist.github.com"])
		expect(
			installWarnings({
				host_permissions: ["https://a.example/*", "https://b.example/*", "https://c.example/*"],
			}),
		).toEqual(["Read and change your data on a.example, b.example, and c.example"])
		expect(
			installWarnings({
				host_permissions: [
					"https://a.example/*",
					"https://b.example/*",
					"https://c.example/*",
					"https://d.example/*",
				],
			}),
		).toEqual(["Read and change your data on a number of websites"])
	})

	it("names a wildcard domain as all its sites, and leaves out what it covers", () => {
		expect(
			installWarnings({
				host_permissions: ["*://*.google.com/*", "https://mail.google.com/*", "https://google.com/"],
			}),
		).toEqual(["Read and change your data on all google.com sites"])
	})

	it("reads Manifest V2's sites from its permissions, and ports and paths not at all", () => {
		expect(installWarnings({ permissions: ["storage", "http://localhost:8080/api/*"] })).toEqual([
			"Read and change your data on localhost",
		])
	})

	it("leaves files and other schemes out of the sites", () => {
		expect(installWarnings({ host_permissions: ["file:///*", "chrome-extension://abc/*"] })).toEqual([])
	})

	it("puts the permissions in Chrome's words after the sites, in the manifest's order", () => {
		expect(
			installWarnings({
				permissions: ["downloads", "storage", "tabs", "nativeMessaging", "activeTab"],
				host_permissions: ["<all_urls>"],
			}),
		).toEqual([
			"Read and change all your data on all websites",
			"Manage your downloads",
			"Communicate with cooperating native applications",
		])
	})

	it("leaves out reading the history and the sites' icons when every site can be read and changed", () => {
		expect(
			installWarnings({
				permissions: ["tabs", "favicon", "bookmarks"],
				host_permissions: ["<all_urls>"],
			}),
		).toEqual(["Read and change all your data on all websites", "Read and change your bookmarks"])
		expect(
			installWarnings({ permissions: ["tabs", "favicon"], host_permissions: ["https://github.com/*"] }),
		).toEqual([
			"Read and change your data on github.com",
			"Read your browsing history",
			"Read the icons of the websites you visit",
		])
	})

	it("says nothing of the permissions Chrome installs without a word", () => {
		expect(
			installWarnings({
				permissions: ["storage", "alarms", "contextMenus", "scripting", "offscreen", "activeTab"],
			}),
		).toEqual([])
	})

	it("says reading the history once, and not at all when the history can be changed", () => {
		expect(installWarnings({ permissions: ["tabs", "webNavigation"] })).toEqual([
			"Read your browsing history",
		])
		expect(installWarnings({ permissions: ["tabs", "history", "webNavigation"] })).toEqual([
			"Read and change your browsing history",
		])
	})

	it("counts a proxy as reaching every site", () => {
		expect(
			installWarnings({ permissions: ["proxy"], host_permissions: ["https://github.com/*"] }),
		).toEqual(["Read and change all your data on all websites"])
	})

	it("names a permission it has no words for as it is", () => {
		expect(installWarnings({ permissions: ["tabCapture"] })).toEqual(["Use the “tabCapture” permission"])
	})

	it("warns of nothing it cannot read, and skips the entries it cannot", () => {
		expect(installWarnings("not a manifest")).toEqual([])
		expect(installWarnings({ permissions: "tabs" })).toEqual([])
		expect(
			installWarnings({
				permissions: [{ fileSystem: ["write"] }, "bookmarks"],
				content_scripts: ["nonsense", { matches: ["https://github.com/*"] }],
			}),
		).toEqual(["Read and change your data on github.com", "Read and change your bookmarks"])
	})
})

describe("nameLocales", () => {
	it("tries the browser's locale, then its language, then the extension's default", () => {
		expect(nameLocales("en-US", "de")).toEqual(["en_US", "en", "de"])
		expect(nameLocales("fr", "fr")).toEqual(["fr"])
		expect(nameLocales("pt-BR", undefined)).toEqual(["pt_BR", "pt"])
	})
})

describe("manifestName", () => {
	const messages = new Map([
		["en", JSON.stringify({ appName: { message: "Bitwarden Password Manager" } })],
		["de", JSON.stringify({ APPNAME: { message: "Bitwarden Passwortmanager" } })],
	])
	const read = (locale: string) => messages.get(locale)

	it("gives a plain name as it is", () => {
		expect(manifestName({ name: "Dark Reader" }, "en-US", read)).toBe("Dark Reader")
	})

	it("looks a message name up in the first locale that has it, whatever its case", () => {
		const manifest = { name: "__MSG_appName__", default_locale: "en" }
		expect(manifestName(manifest, "de-DE", read)).toBe("Bitwarden Passwortmanager")
		expect(manifestName(manifest, "ja", read)).toBe("Bitwarden Password Manager")
	})

	it("keeps the message name when no locale has it, and gives none without a name", () => {
		expect(manifestName({ name: "__MSG_missing__", default_locale: "en" }, "en", read)).toBe(
			"__MSG_missing__",
		)
		expect(manifestName({}, "en", read)).toBeNull()
	})
})

describe("manifestIcon", () => {
	it("takes the smallest icon at least as big as asked, or else the biggest", () => {
		const icons = { "16": "icons/16.png", "48": "icons/48.png", "128": "icons/128.png" }
		expect(manifestIcon({ icons }, 32)).toBe("icons/48.png")
		expect(manifestIcon({ icons }, 16)).toBe("icons/16.png")
		expect(manifestIcon({ icons }, 256)).toBe("icons/128.png")
	})

	it("falls back to the toolbar button's icon, which may be a single file", () => {
		expect(manifestIcon({ action: { default_icon: { "32": "/button.png" } } }, 32)).toBe("button.png")
		expect(manifestIcon({ browser_action: { default_icon: "button.png" } }, 32)).toBe("button.png")
	})

	it("gives none for a manifest without icons", () => {
		expect(manifestIcon({ name: "Plain" }, 32)).toBeNull()
		expect(manifestIcon(null, 32)).toBeNull()
	})
})

describe("manifestShortcut", () => {
	const asking = (suggested_key: unknown, platform: "mac" | "windows" | "linux" = "mac") =>
		manifestShortcut(
			{ commands: { _execute_action: { suggested_key }, lock: { description: "Lock" } } },
			platform,
		)

	it("reads the keys a Mac has, where Ctrl is ⌘ and MacCtrl is ⌃", () => {
		expect(asking({ default: "Ctrl+Shift+Y", mac: "Command+Shift+U" })).toBe("⇧⌘U")
		expect(asking({ default: "Ctrl+Shift+X" })).toBe("⇧⌘X")
		expect(asking({ default: "Alt+Shift+L", mac: "MacCtrl+Shift+L" })).toBe("⌃⇧L")
		expect(asking("Ctrl+Period")).toBe("⌘.")
	})

	it("reads another system's own keys, and none only a Mac has", () => {
		const keys = { default: "Ctrl+Shift+Y", mac: "Command+Shift+U", linux: "Ctrl+Shift+E" }
		expect(asking(keys, "windows")).toBe("⇧⌘Y")
		expect(asking(keys, "linux")).toBe("⇧⌘E")
		expect(asking({ default: "MacCtrl+Shift+L" }, "windows")).toBeNull()
	})

	it("gives none for a button without keys, or keys it cannot read", () => {
		expect(asking({ windows: "Ctrl+Shift+X" })).toBeNull()
		expect(asking({ default: "MediaPlayPause" })).toBeNull()
		expect(
			manifestShortcut({ commands: { lock: { suggested_key: { default: "Ctrl+L" } } } }, "mac"),
		).toBeNull()
		expect(manifestShortcut({ name: "Plain" }, "mac")).toBeNull()
	})
})
