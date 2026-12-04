import { describe, expect, it } from "vitest"
import { detectPlatform, downloadsFor } from "./downloads.ts"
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
	it("names each file as the releases publish it", () => {
		const base = `https://github.com/Makisuo/bark-releases/releases/download/v${VERSION}`
		expect(downloadsFor("Mac").primary.href).toBe(`${base}/Bark-${VERSION}-arm64.dmg`)
		expect(downloadsFor("Windows").primary.href).toBe(`${base}/Bark-${VERSION}-win-x64.exe`)
		expect(downloadsFor("Linux").primary.href).toBe(`${base}/Bark-${VERSION}-linux-x64.AppImage`)
		expect(downloadsFor("Linux").others.map((other) => other.href)).toContain(
			`${base}/Bark-${VERSION}-linux-arm64.deb`,
		)
	})
})
