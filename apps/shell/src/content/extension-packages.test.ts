import { describe, expect, it } from "vitest"
import { asInstalled, webStoreInstallOf as installOf } from "./extension-packages.ts"

const onePassword = "aeblfdkhhhdcdjpifhhbdiojplfjncoa"
const sharedModule = "nmmhkkegccagdldgiimedpiccmgmieda"
const storePage = `https://chromewebstore.google.com/detail/1password-password-manager/${onePassword}`

/** The address Chrome's installer downloads `id` from (`WebstoreInstaller::GetWebstoreInstallURL`). */
const installerUrl = (id: string, base = "https://clients2.google.com/service/update2/crx") =>
	`${base}?response=redirect&os=mac&arch=arm64&os_arch=arm64&prod=chromecrx&prodchannel=` +
	`&prodversion=158.0.8127.108&lang=en-US&acceptformat=crx3,puff` +
	`&x=${encodeURIComponent(`id=${id}&installsource=ondemand&uc`)}&authuser=0`

/** What `webStoreInstallOf` makes of a download Chrome's installer asked for. */
const webStoreInstallOf = (download: Omit<Parameters<typeof installOf>[0], "installer">) =>
	installOf({ ...download, installer: true })

const pageAt = (url: string, destroyed = false) => ({ url: () => url, isDestroyed: () => destroyed })

describe("webStoreInstallOf", () => {
	it("recognises Chrome's installer fetching the extension from its store page", () => {
		expect(webStoreInstallOf({ originalUrl: installerUrl(onePassword), page: pageAt(storePage) })).toBe(
			onePassword,
		)
		for (const page of [
			`https://chromewebstore.google.com/detail/${onePassword}?hl=en`,
			`${storePage}/reviews`,
			// A name that could be an id is still the name.
			`https://chromewebstore.google.com/detail/${"a".repeat(32)}/${onePassword}`,
		])
			expect(webStoreInstallOf({ originalUrl: installerUrl(onePassword), page: pageAt(page) })).toBe(
				onePassword,
			)
	})

	it("installs the extension the page is about when the installer fetches a shared module first", () => {
		expect(webStoreInstallOf({ originalUrl: installerUrl(sharedModule), page: pageAt(storePage) })).toBe(
			onePassword,
		)
	})

	it("takes the requested extension on a store page that names none", () => {
		expect(
			webStoreInstallOf({
				originalUrl: installerUrl(onePassword),
				page: pageAt("https://chromewebstore.google.com/search/password"),
			}),
		).toBe(onePassword)
	})

	it("leaves a package a page asked for alone, even with the store's page in its tab", () => {
		expect(
			installOf({ originalUrl: installerUrl(onePassword), page: pageAt(storePage), installer: false }),
		).toBeUndefined()
	})

	it("leaves every other download alone", () => {
		const page = pageAt(storePage)
		for (const originalUrl of [
			"https://files.example/1password.crx",
			installerUrl(onePassword, "http://clients2.google.com/service/update2/crx"),
			installerUrl(onePassword, "https://clients2.google.com.evil.example/service/update2/crx"),
			installerUrl(onePassword, "https://clients2.google.com/service/update2/crx/more"),
			"https://clients2.google.com/service/update2/crx?response=redirect",
			"https://clients2.google.com/service/update2/crx?x=installsource%3Dondemand",
			installerUrl("not-an-extension-id"),
			installerUrl(onePassword.toUpperCase()),
			// Bark's own tab helper, which is never a package of the person's.
			installerUrl("mphnednlfgfjienimfdonhkgjdfemfkf"),
			"not a url",
		])
			expect(webStoreInstallOf({ originalUrl, page })).toBeUndefined()
	})

	it("downloads the package as a file when it did not start on the store's own pages", () => {
		const originalUrl = installerUrl(onePassword)
		for (const page of [
			undefined,
			pageAt(storePage, true),
			pageAt(`http://chromewebstore.google.com/detail/1password/${onePassword}`),
			pageAt(`https://chromewebstore.google.com.evil.example/detail/1password/${onePassword}`),
			pageAt("https://example.com/download-1password"),
			pageAt("about:blank"),
		])
			expect(webStoreInstallOf({ originalUrl, page })).toBeUndefined()
	})
})

describe("asInstalled", () => {
	it("puts the first installed first, and one order on those that say no time", () => {
		const folders = [
			{ id: "c", made: 0 },
			{ id: "a", made: 20 },
			{ id: "d", made: 10 },
			{ id: "b", made: 0 },
		]
		expect(asInstalled(folders)).toEqual(["b", "c", "d", "a"])
	})
})
