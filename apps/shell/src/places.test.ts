import { describe, expect, it } from "vitest"
import { arcDirectoriesOf, browserAppsOf, chromiumHomesOf, placesFrom } from "./places.ts"

const mac = placesFrom({}, "/Users/ada")
const windows = placesFrom({ LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local" }, "C:\\Users\\ada")
const linux = placesFrom({}, "/home/ada")

describe("chromiumHomesOf", () => {
	it("finds each browser where it keeps its profiles on macOS, Windows and Linux", () => {
		const chromeOf = (platform: NodeJS.Platform, places: typeof mac) =>
			chromiumHomesOf(platform, places).find((home) => home.browser === "Chrome")?.userData
		expect(chromeOf("darwin", mac)).toBe("/Users/ada/Library/Application Support/Google/Chrome")
		expect(chromeOf("win32", windows)).toBe("C:\\Users\\ada\\AppData\\Local\\Google\\Chrome\\User Data")
		expect(chromeOf("linux", linux)).toBe("/home/ada/.config/google-chrome")
		expect(chromiumHomesOf("win32", windows).map((home) => home.browser)).toEqual([
			"Chrome",
			"Edge",
			"Brave",
			"Vivaldi",
			"Chromium",
		])
	})

	it("finds Dia's profiles in its User Data on macOS, the only place it has a build Bark knows", () => {
		const diaOf = (platform: NodeJS.Platform, places: typeof mac) =>
			chromiumHomesOf(platform, places).find((home) => home.browser === "Dia")?.userData
		expect(diaOf("darwin", mac)).toBe("/Users/ada/Library/Application Support/Dia/User Data")
		expect(diaOf("win32", windows)).toBeUndefined()
		expect(diaOf("linux", linux)).toBeUndefined()
	})

	it("reads XDG_CONFIG_HOME on Linux", () => {
		const homes = chromiumHomesOf("linux", placesFrom({ XDG_CONFIG_HOME: "/cfg" }, "/home/ada"))
		expect(homes.find((home) => home.browser === "Brave")?.userData).toBe(
			"/cfg/BraveSoftware/Brave-Browser",
		)
	})
})

describe("browserAppsOf", () => {
	it("finds a browser's app in either Applications folder on macOS, and none elsewhere", () => {
		expect(browserAppsOf("darwin", mac, "Brave")).toEqual([
			"/Applications/Brave Browser.app",
			"/Users/ada/Applications/Brave Browser.app",
		])
		expect(browserAppsOf("win32", windows, "Brave")).toEqual([])
		expect(browserAppsOf("linux", linux, "Brave")).toEqual([])
	})
})

describe("arcDirectoriesOf", () => {
	it("is one folder on macOS, and none on Linux", () => {
		expect(arcDirectoriesOf("darwin", mac, [])).toEqual(["/Users/ada/Library/Application Support/Arc"])
		expect(arcDirectoriesOf("linux", linux, [])).toEqual([])
	})

	it("looks in Arc's package's folder on Windows, then in Local\\Arc", () => {
		expect(
			arcDirectoriesOf("win32", windows, [
				"Microsoft.WindowsCalculator_8wekyb3d8bbwe",
				"TheBrowserCompany.Arc_ttt1ap7aakyb4",
			]),
		).toEqual([
			"C:\\Users\\ada\\AppData\\Local\\Packages\\TheBrowserCompany.Arc_ttt1ap7aakyb4\\LocalCache\\Local\\Arc",
			"C:\\Users\\ada\\AppData\\Local\\Arc",
		])
	})
})
