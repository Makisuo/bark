import { describe, expect, it } from "vitest"
import { detectPlatform, downloadsFor, macChipOf, offerLabelFor } from "./downloads.ts"
import { VERSION } from "./release.ts"

const MAC =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
const WINDOWS =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
const LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0"
const ANDROID =
	"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
const IPHONE =
	"Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"

describe("detectPlatform", () => {
	it("reads each computer's user agent", () => {
		expect(detectPlatform(MAC, undefined)).toBe("Mac")
		expect(detectPlatform(WINDOWS, undefined)).toBe("Windows")
		expect(detectPlatform(LINUX, undefined)).toBe("Linux")
	})

	it("leaves phones out, though Android says Linux and an iPhone says Mac", () => {
		expect(detectPlatform(ANDROID, "Android")).toBeNull()
		expect(detectPlatform(IPHONE, undefined)).toBeNull()
	})

	it("reads Chromium's platform hint with the user agent", () => {
		expect(detectPlatform("Mozilla/5.0", "Windows")).toBe("Windows")
		expect(detectPlatform("Mozilla/5.0", "macOS")).toBe("Mac")
		expect(detectPlatform("Mozilla/5.0", "Linux")).toBe("Linux")
		expect(detectPlatform("Mozilla/5.0", undefined)).toBeNull()
	})
})

describe("downloadsFor", () => {
	it("names each file as the releases publish it, in this version's release", () => {
		const base = `https://github.com/Makisuo/bark-releases/releases/download/v${VERSION}`
		expect(downloadsFor("Mac", "Versioned").primary.href).toBe(`${base}/Bark-${VERSION}-arm64.dmg`)
		expect(downloadsFor("Windows", "Versioned").primary.href).toBe(`${base}/Bark-${VERSION}-win-x64.exe`)
		expect(downloadsFor("Linux", "Versioned").primary.href).toBe(
			`${base}/Bark-${VERSION}-linux-x64.AppImage`,
		)
		expect(downloadsFor("Linux", "Versioned").others.map((other) => other.href)).toContain(
			`${base}/Bark-${VERSION}-linux-arm64.deb`,
		)
	})

	it("links to the latest release by the names the Release workflow gives the installers", () => {
		const latest = "https://github.com/Makisuo/bark-releases/releases/latest/download"
		expect(downloadsFor("Mac", "Stable").primary.href).toBe(`${latest}/Bark-mac-arm64.dmg`)
		expect(downloadsFor("Windows", "Stable").primary.href).toBe(`${latest}/Bark-windows-x64.exe`)
		expect(downloadsFor("Linux", "Stable").primary.href).toBe(`${latest}/Bark-linux-x64.AppImage`)
		// The portable zip has no such name, so it stays in this version's release.
		expect(downloadsFor("Windows", "Stable").others.map((other) => other.href)).toEqual([
			`https://github.com/Makisuo/bark-releases/releases/download/v${VERSION}/Bark-${VERSION}-win-x64.zip`,
		])
	})

	it("offers a Mac the disk image for its chip first, and the other under it", () => {
		const base = `https://github.com/Makisuo/bark-releases/releases/download/v${VERSION}`
		expect(downloadsFor("Mac", "Versioned", "Intel").primary.href).toBe(`${base}/Bark-${VERSION}-x64.dmg`)
		expect(downloadsFor("Mac", "Versioned", "Intel").others[0]?.href).toBe(
			`${base}/Bark-${VERSION}-arm64.dmg`,
		)
		expect(downloadsFor("Mac", "Versioned").others[0]?.href).toBe(`${base}/Bark-${VERSION}-x64.dmg`)
	})
})

describe("macChipOf", () => {
	it("believes Chromium's architecture", () => {
		expect(macChipOf({ architecture: "arm", renderer: undefined })).toBe("AppleSilicon")
		expect(macChipOf({ architecture: "x86", renderer: "Apple M1" })).toBe("Intel")
	})

	it("reads the graphics card WebGL names when there is no architecture", () => {
		expect(macChipOf({ architecture: undefined, renderer: "Apple M2 Pro" })).toBe("AppleSilicon")
		expect(macChipOf({ architecture: undefined, renderer: "Intel(R) Iris(TM) Plus Graphics 655" })).toBe(
			"Intel",
		)
		expect(macChipOf({ architecture: undefined, renderer: "AMD Radeon Pro 5500M OpenGL Engine" })).toBe(
			"Intel",
		)
	})

	it("does not guess when the browser hides the card, as Safari does", () => {
		expect(macChipOf({ architecture: undefined, renderer: "Apple GPU" })).toBe("Unknown")
		expect(macChipOf({ architecture: "", renderer: undefined })).toBe("Unknown")
	})
})

describe("offerLabelFor", () => {
	it("says which Macs the disk image is for until it knows the chip", () => {
		expect(offerLabelFor("Mac", "Unknown")).toBe("Download for Apple silicon")
		expect(offerLabelFor("Mac", "AppleSilicon")).toBe("Download for Mac")
		expect(offerLabelFor("Mac", "Intel")).toBe("Download for Intel Mac")
	})

	it("offers Windows and Linux theirs whatever the chip", () => {
		expect(offerLabelFor("Windows", "Intel")).toBe("Download for Windows")
		expect(offerLabelFor("Linux", "Unknown")).toBe("Download for Linux")
	})
})
