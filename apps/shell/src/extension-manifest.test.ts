import { describe, expect, it } from "vitest"
import { installWarnings, manifestName, nameLocales } from "./extension-manifest.ts"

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
