/**
 * Where other browsers keep their files on macOS, Windows and Linux: Arc's sidebar and profile, the
 * `User Data` of Chrome and the browsers built like it, and Firefox's `profiles.ini`. Pure, so it is tested without them.
 */
import type { ChromiumBrowser } from "@bark/protocol"
import { posix, win32 } from "node:path"

/** Where a user's files are, which say where each browser keeps its own. */
export interface Places {
	readonly home: string
	/** `%LOCALAPPDATA%` on Windows. */
	readonly localAppData: string
	/** `%APPDATA%` on Windows. */
	readonly appData: string
	/** `$XDG_CONFIG_HOME` on Linux, `~/.config` without it. */
	readonly configHome: string
}

/** The places for this user, from the environment the app was started in. */
export const placesFrom = (env: NodeJS.ProcessEnv, home: string): Places => ({
	home,
	localAppData: env["LOCALAPPDATA"] ?? win32.join(home, "AppData", "Local"),
	appData: env["APPDATA"] ?? win32.join(home, "AppData", "Roaming"),
	configHome: env["XDG_CONFIG_HOME"] ?? posix.join(home, ".config"),
})

/** A browser's `User Data` folder, which holds `Local State` and a folder for each profile. */
export interface ChromiumHome {
	readonly browser: ChromiumBrowser
	readonly userData: string
}

const home = (browser: ChromiumBrowser, userData: string): ChromiumHome => ({ browser, userData })

/**
 * Where each browser keeps its profiles on `platform`, whether it is installed or not. Arc is not among
 * them: where it is depends on the folders there are (`arcDirectoriesOf`).
 */
export const chromiumHomesOf = (
	platform: NodeJS.Platform,
	places: Omit<Places, "appData">,
): ReadonlyArray<ChromiumHome> => {
	if (platform === "darwin") {
		const support = posix.join(places.home, "Library", "Application Support")
		return [
			home("Chrome", posix.join(support, "Google", "Chrome")),
			home("Edge", posix.join(support, "Microsoft Edge")),
			home("Brave", posix.join(support, "BraveSoftware", "Brave-Browser")),
			home("Vivaldi", posix.join(support, "Vivaldi")),
			home("Dia", posix.join(support, "Dia", "User Data")),
			home("Chromium", posix.join(support, "Chromium")),
		]
	}
	if (platform === "win32") {
		const local = places.localAppData
		return [
			home("Chrome", win32.join(local, "Google", "Chrome", "User Data")),
			home("Edge", win32.join(local, "Microsoft", "Edge", "User Data")),
			home("Brave", win32.join(local, "BraveSoftware", "Brave-Browser", "User Data")),
			home("Vivaldi", win32.join(local, "Vivaldi", "User Data")),
			home("Chromium", win32.join(local, "Chromium", "User Data")),
		]
	}
	const config = places.configHome
	return [
		home("Chrome", posix.join(config, "google-chrome")),
		home("Edge", posix.join(config, "microsoft-edge")),
		home("Brave", posix.join(config, "BraveSoftware", "Brave-Browser")),
		home("Vivaldi", posix.join(config, "vivaldi")),
		home("Chromium", posix.join(config, "chromium")),
		// Installed as a Flatpak or a Snap, each keeps its files in a sandbox of its own.
		home(
			"Chrome",
			posix.join(places.home, ".var", "app", "com.google.Chrome", "config", "google-chrome"),
		),
		home(
			"Brave",
			posix.join(
				places.home,
				".var",
				"app",
				"com.brave.Browser",
				"config",
				"BraveSoftware",
				"Brave-Browser",
			),
		),
		home("Chromium", posix.join(places.home, "snap", "chromium", "common", "chromium")),
	]
}

/** What each browser's app is called in macOS's Applications folder. */
const APPS = {
	Chrome: "Google Chrome",
	Edge: "Microsoft Edge",
	Brave: "Brave Browser",
	Vivaldi: "Vivaldi",
	Dia: "Dia",
	Chromium: "Chromium",
	Arc: "Arc",
	Firefox: "Firefox",
} satisfies Record<ChromiumBrowser, string>

/**
 * Where the browser's app may be on `platform`, everyone's before the user's own. None but on macOS, the one
 * system whose shell can read an app's icon.
 */
export const browserAppsOf = (
	platform: NodeJS.Platform,
	{ home }: Pick<Places, "home">,
	browser: ChromiumBrowser,
): ReadonlyArray<string> =>
	platform === "darwin"
		? ["/Applications", posix.join(home, "Applications")].map((folder) =>
				posix.join(folder, `${APPS[browser]}.app`),
			)
		: []

/** The folders Firefox may keep its `profiles.ini` in on `platform`, a Flatpak's and a Snap's on Linux too. */
export const firefoxHomesOf = (platform: NodeJS.Platform, places: Places): ReadonlyArray<string> => {
	if (platform === "darwin") return [posix.join(places.home, "Library", "Application Support", "Firefox")]
	if (platform === "win32") return [win32.join(places.appData, "Mozilla", "Firefox")]
	return [
		posix.join(places.configHome, "mozilla", "firefox"),
		posix.join(places.home, ".mozilla", "firefox"),
		posix.join(places.home, ".var", "app", "org.mozilla.firefox", ".mozilla", "firefox"),
		posix.join(places.home, "snap", "firefox", "common", ".mozilla", "firefox"),
	]
}

/**
 * Where Arc may keep its sidebar (`StorableSidebar.json`) and its Chromium profile (`User Data`), most
 * likely first. On macOS it is one folder. Arc for Windows is a packaged app, so its files are under the
 * package's folder in `%LOCALAPPDATA%\Packages` (`TheBrowserCompany.Arc_` and a publisher hash), of which
 * `packages` are the names; some installs keep them in `%LOCALAPPDATA%\Arc` instead. Arc has no Linux build.
 */
export const arcDirectoriesOf = (
	platform: NodeJS.Platform,
	places: Places,
	packages: ReadonlyArray<string>,
): ReadonlyArray<string> => {
	if (platform === "darwin") return [posix.join(places.home, "Library", "Application Support", "Arc")]
	if (platform !== "win32") return []
	return [
		...packages
			.filter((name) => name.startsWith("TheBrowserCompany.Arc"))
			.toSorted()
			.map((name) => win32.join(places.localAppData, "Packages", name, "LocalCache", "Local", "Arc")),
		win32.join(places.localAppData, "Arc"),
	]
}
