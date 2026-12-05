import { describe, expect, it } from "vitest"
import { desktopFileOf, isBarkChoice, registryBytesOf, registryFileOf } from "./default-browser.ts"

describe("registryFileOf", () => {
	const file = registryFileOf("C:\\Users\\ada\\AppData\\Local\\Programs\\Bark\\Bark.exe")

	it("says Bark is a browser for http and https, and names it in RegisteredApplications", () => {
		expect(file.startsWith("Windows Registry Editor Version 5.00\r\n")).toBe(true)
		expect(file).toContain(
			'[HKEY_CURRENT_USER\\Software\\Clients\\StartMenuInternet\\Bark\\Capabilities\\URLAssociations]\r\n"http"="BarkURL"\r\n"https"="BarkURL"',
		)
		expect(file).toContain(
			'[HKEY_CURRENT_USER\\Software\\RegisteredApplications]\r\n"Bark"="Software\\\\Clients\\\\StartMenuInternet\\\\Bark\\\\Capabilities"',
		)
	})

	it("opens a link with the app, the link in quotes after the end of its switches", () => {
		expect(file).toContain(
			'[HKEY_CURRENT_USER\\Software\\Classes\\BarkURL\\shell\\open\\command]\r\n@="\\"C:\\\\Users\\\\ada\\\\AppData\\\\Local\\\\Programs\\\\Bark\\\\Bark.exe\\" -- \\"%1\\""',
		)
		expect(file).toContain('"URL Protocol"=""')
	})

	it("puts the app's folder before the link when it is Electron run from the workspace", () => {
		expect(registryFileOf("C:\\electron.exe", ["C:\\bark\\apps\\shell"])).toContain(
			'@="\\"C:\\\\electron.exe\\" \\"C:\\\\bark\\\\apps\\\\shell\\" -- \\"%1\\""',
		)
	})

	it("is written as UTF-16 after a byte order mark, as reg import reads it", () => {
		const bytes = registryBytesOf("W")
		expect([...bytes]).toEqual([0xff, 0xfe, 0x57, 0x00])
	})
})

describe("isBarkChoice", () => {
	it("reads reg query's answer for the ProgID the user picked for https", () => {
		const answer = (progId: string) =>
			`\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice\r\n    ProgId    REG_SZ    ${progId}\r\n\r\n`
		expect(isBarkChoice(answer("BarkURL"))).toBe(true)
		expect(isBarkChoice(answer("ChromeHTML"))).toBe(false)
		expect(isBarkChoice("")).toBe(false)
	})
})

describe("desktopFileOf", () => {
	it("is the .desktop file Electron was told of, else the one Linux packages install", () => {
		expect(desktopFileOf({})).toBe("bark.desktop")
		expect(desktopFileOf({ CHROME_DESKTOP: "appimagekit-bark.desktop" })).toBe("appimagekit-bark.desktop")
	})
})
