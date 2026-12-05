/**
 * Where other browsers keep their files on macOS, Windows and Linux: Arc's sidebar and profile. Pure, so
 * it is tested without them.
 */
import { posix, win32 } from "node:path"

/** Where a user's files are, which say where each browser keeps its own. */
export interface Places {
	readonly home: string
	/** `%LOCALAPPDATA%` on Windows. */
	readonly localAppData: string
	/** `$XDG_CONFIG_HOME` on Linux, `~/.config` without it. */
	readonly configHome: string
}

/** The places for this user, from the environment the app was started in. */
export const placesFrom = (env: NodeJS.ProcessEnv, home: string): Places => ({
	home,
	localAppData: env["LOCALAPPDATA"] ?? win32.join(home, "AppData", "Local"),
	configHome: env["XDG_CONFIG_HOME"] ?? posix.join(home, ".config"),
})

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
