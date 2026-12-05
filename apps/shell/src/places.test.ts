import { describe, expect, it } from "vitest"
import { arcDirectoriesOf, placesFrom } from "./places.ts"

const mac = placesFrom({}, "/Users/ada")
const windows = placesFrom({ LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local" }, "C:\\Users\\ada")
const linux = placesFrom({}, "/home/ada")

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
