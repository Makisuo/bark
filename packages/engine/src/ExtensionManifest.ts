/**
 * What an extension's `manifest.json` says it can do, in the words Chrome's "Add extension?" prompt uses:
 * the sites it can read and change (its host permissions and where its content scripts run) and its API
 * permissions. A permission Chrome does not warn about says nothing; one this does not know is named as
 * it is. The browser asks the person with it, and an engine names and draws an extension with it.
 */
import { chordOfQuery } from "@bark/protocol"
import { Option, Predicate, Schema } from "effect"

const Manifest = Schema.Struct({
	name: Schema.optionalKey(Schema.String),
	default_locale: Schema.optionalKey(Schema.String),
	permissions: Schema.optionalKey(Schema.Array(Schema.Unknown)),
	host_permissions: Schema.optionalKey(Schema.Array(Schema.Unknown)),
	content_scripts: Schema.optionalKey(Schema.Array(Schema.Unknown)),
})
const decodeManifest = Schema.decodeUnknownOption(Manifest)
const ContentScript = Schema.Struct({ matches: Schema.optionalKey(Schema.Array(Schema.Unknown)) })
const decodeContentScript = Schema.decodeUnknownOption(ContentScript)

const ALL_SITES = "Read and change all your data on all websites"
const READ_HISTORY = "Read your browsing history"
const CHANGE_HISTORY = "Read and change your browsing history"
const READ_ICONS = "Read the icons of the websites you visit"

/** Chrome's line for each permission it warns about. */
const WARNINGS: ReadonlyMap<string, string> = new Map([
	["audioCapture", "Use your microphone"],
	["bookmarks", "Read and change your bookmarks"],
	["clipboardRead", "Read data you copy and paste"],
	["clipboardWrite", "Modify data you copy and paste"],
	[
		"contentSettings",
		"Change your settings that control websites' access to features such as cookies, JavaScript, plugins, geolocation, microphone, camera etc.",
	],
	["debugger", "Access the page debugger backend"],
	["declarativeNetRequest", "Block content on any page"],
	["declarativeNetRequestFeedback", READ_HISTORY],
	["desktopCapture", "Capture content of your screen"],
	["downloads", "Manage your downloads"],
	["downloads.open", "Open downloaded files"],
	["favicon", READ_ICONS],
	["geolocation", "Detect your physical location"],
	["history", CHANGE_HISTORY],
	["identity.email", "Know your email address"],
	["management", "Manage your apps, extensions, and themes"],
	["nativeMessaging", "Communicate with cooperating native applications"],
	["notifications", "Display notifications"],
	["privacy", "Change your privacy-related settings"],
	["proxy", ALL_SITES],
	["readingList", "Read and change entries in the reading list"],
	["system.storage", "Identify and eject storage devices"],
	["tabGroups", "View and manage your tab groups"],
	["tabs", READ_HISTORY],
	["topSites", "Read a list of your most frequently visited websites"],
	["ttsEngine", "Read all text spoken using synthesized speech"],
	["videoCapture", "Use your camera"],
	["webNavigation", READ_HISTORY],
])

/** What reading and changing every site already says, which Chrome then leaves out. */
const COVERED_BY_ALL_SITES: ReadonlySet<string> = new Set([READ_HISTORY, READ_ICONS])

/** The permissions Chrome installs without a word. */
const SILENT: ReadonlySet<string> = new Set([
	"action",
	"activeTab",
	"alarms",
	"background",
	"commands",
	"contextMenus",
	"cookies",
	"declarativeContent",
	"declarativeNetRequestWithHostAccess",
	"dns",
	"fontSettings",
	"gcm",
	"i18n",
	"identity",
	"idle",
	"offscreen",
	"power",
	"runtime",
	"scripting",
	"search",
	"sessions",
	"sidePanel",
	"storage",
	"system.cpu",
	"system.display",
	"system.memory",
	"tts",
	"unlimitedStorage",
	"userScripts",
	"webRequest",
	"webRequestAuthProvider",
	"webRequestBlocking",
])

/** `scheme://host/path`, the shape of a match pattern; `<all_urls>` is matched on its own. */
const PATTERN = /^([a-z*-]+):\/\/([^/]*)(?:\/.*)?$/
const WEB_SCHEMES: ReadonlySet<string> = new Set(["*", "http", "https", "ws", "wss"])

/** The site a match pattern names: `all` for every one, `null` for none on the web (a file, another scheme). */
const siteOf = (pattern: string): string | null => {
	if (pattern === "<all_urls>") return "all"
	const match = PATTERN.exec(pattern)
	if (match === null) return null
	const [, scheme = "", host = ""] = match
	if (!WEB_SCHEMES.has(scheme)) return null
	const name = host.replace(/:\d+$/, "")
	if (name === "*") return "all"
	if (name === "") return null
	return name.startsWith("*.") ? `all ${name.slice(2)} sites` : name
}

/** The domain a site's wildcard covers (`all google.com sites` covers `mail.google.com`), or `null`. */
const coveredBy = (site: string) => /^all (.+) sites$/.exec(site)?.[1] ?? null

/** Chrome's line for the sites an extension can read and change, or `null` for none. */
const sitesLine = (sites: ReadonlyArray<string>): string | null => {
	const domains = sites.flatMap((site) => coveredBy(site) ?? [])
	const shown = sites.filter(
		(site) =>
			coveredBy(site) !== null ||
			!domains.some((domain) => site === domain || site.endsWith(`.${domain}`)),
	)
	const [first, second, third] = shown
	if (first === undefined) return null
	if (second === undefined) return `Read and change your data on ${first}`
	if (third === undefined) return `Read and change your data on ${first} and ${second}`
	if (shown.length === 3) return `Read and change your data on ${first}, ${second}, and ${third}`
	return "Read and change your data on a number of websites"
}

const isPattern = (permission: string) => permission === "<all_urls>" || permission.includes("://")

/**
 * BOUNDARY: `manifest` is an extension's `manifest.json` as the store or its file gave it; what is read
 * of it is decoded first, and a manifest that cannot be read warns of nothing.
 *
 * What it can do, one line each, in Chrome's words and order: the sites first, then each permission as
 * the manifest lists it, without saying the same twice.
 */
export const installWarnings = (manifest: unknown): ReadonlyArray<string> => {
	const decoded = decodeManifest(manifest)
	if (Option.isNone(decoded)) return []
	const { permissions = [], host_permissions = [], content_scripts = [] } = decoded.value
	const named = permissions.filter(Predicate.isString)
	const patterns = [
		// Manifest V2 lists the sites among its permissions.
		...named.filter(isPattern),
		...host_permissions.filter(Predicate.isString),
		...content_scripts.flatMap((script) =>
			Option.match(decodeContentScript(script), {
				onNone: () => [],
				onSome: ({ matches = [] }) => matches.filter(Predicate.isString),
			}),
		),
	]
	const sites = [...new Set(patterns.flatMap((pattern) => siteOf(pattern) ?? []))]
	const lines = named
		.filter((permission) => !isPattern(permission) && !SILENT.has(permission))
		.map((permission) => WARNINGS.get(permission) ?? `Use the “${permission}” permission`)
	const all = sites.includes("all") || lines.includes(ALL_SITES)
	const sitesWarning = all ? ALL_SITES : sitesLine(sites)
	const rest = lines.filter(
		(line) =>
			line !== ALL_SITES &&
			!(all && COVERED_BY_ALL_SITES.has(line)) &&
			// Changing the history says more than reading it.
			!(line === READ_HISTORY && lines.includes(CHANGE_HISTORY)),
	)
	return [...new Set(sitesWarning === null ? rest : [sitesWarning, ...rest])]
}

/**
 * The locales an extension's `_locales` are tried in for its name: the browser's (`en-US` as `en_US`, then
 * `en`), then the extension's own default, as Chrome does.
 */
export const nameLocales = (appLocale: string, defaultLocale: string | undefined): ReadonlyArray<string> => {
	const full = appLocale.replace("-", "_")
	const language = full.split("_")[0] ?? full
	return [...new Set([full, language, ...(defaultLocale === undefined ? [] : [defaultLocale])])].filter(
		(locale) => locale !== "",
	)
}

const Messages = Schema.fromJsonString(
	Schema.Record(Schema.String, Schema.Struct({ message: Schema.String })),
)
const decodeMessages = Schema.decodeUnknownOption(Messages)

/**
 * BOUNDARY: `manifest` and the `messages.json` files `readMessages` gives (or `undefined` for a locale it
 * has none of) are the extension's own files, decoded here.
 *
 * The extension's name as its manifest gives it, with a `__MSG_name__` looked up in its messages, in the
 * first of `nameLocales` that has it; `null` when the manifest names none.
 */
export const manifestName = (
	manifest: unknown,
	appLocale: string,
	readMessages: (locale: string) => string | undefined,
): string | null => {
	const decoded = decodeManifest(manifest)
	if (Option.isNone(decoded) || decoded.value.name === undefined) return null
	const { name, default_locale } = decoded.value
	const key = /^__MSG_(.+)__$/.exec(name)?.[1]?.toLowerCase()
	if (key === undefined) return name
	for (const locale of nameLocales(appLocale, default_locale)) {
		const messages = decodeMessages(readMessages(locale))
		if (Option.isNone(messages)) continue
		// Chrome's message names are not case-sensitive.
		const found = Object.entries(messages.value).find(([each]) => each.toLowerCase() === key)
		if (found !== undefined) return found[1].message
	}
	return name
}

const IconSet = Schema.Record(Schema.String, Schema.String)
const IconManifest = Schema.Struct({
	icons: Schema.optionalKey(Schema.Unknown),
	action: Schema.optionalKey(Schema.Struct({ default_icon: Schema.optionalKey(Schema.Unknown) })),
	browser_action: Schema.optionalKey(Schema.Struct({ default_icon: Schema.optionalKey(Schema.Unknown) })),
})
const decodeIconManifest = Schema.decodeUnknownOption(IconManifest)
const decodeIconSet = Schema.decodeUnknownOption(IconSet)

/** The file of the smallest icon at least `size` pixels square in a set of them, or else of the largest. */
const iconOfSet = (icons: unknown, size: number): string | undefined => {
	if (typeof icons === "string") return icons
	const set = decodeIconSet(icons)
	if (Option.isNone(set)) return undefined
	const sized = Object.entries(set.value)
		.flatMap(([key, file]) => {
			const pixels = Number(key)
			return Number.isFinite(pixels) ? [{ pixels, file }] : []
		})
		.toSorted((a, b) => a.pixels - b.pixels)
	return (sized.find(({ pixels }) => pixels >= size) ?? sized.at(-1))?.file
}

/**
 * The extension's icon at `size` pixels or the nearest above, as a path in its folder: from its `icons`,
 * or else from its toolbar button's, as Chrome's extensions menu shows it. `null` when it has none.
 */
export const manifestIcon = (manifest: unknown, size: number): string | null => {
	const decoded = decodeIconManifest(manifest)
	if (Option.isNone(decoded)) return null
	const { icons, action, browser_action } = decoded.value
	const file =
		iconOfSet(icons, size) ??
		iconOfSet(action?.default_icon, size) ??
		iconOfSet(browser_action?.default_icon, size)
	return file === undefined ? null : file.replace(/^\/+/, "")
}

const decodeOptions = Schema.decodeUnknownOption(
	Schema.Struct({
		options_ui: Schema.optionalKey(Schema.Struct({ page: Schema.optionalKey(Schema.String) })),
		options_page: Schema.optionalKey(Schema.String),
	}),
)

/** The extension's options page as a path in its folder, or `null` when it has none. */
export const manifestOptionsPage = (manifest: unknown): string | null => {
	const decoded = Option.getOrUndefined(decodeOptions(manifest))
	const page = decoded?.options_ui?.page ?? decoded?.options_page
	return page === undefined || page === "" ? null : page.replace(/^\/+/, "")
}

const Keys = Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)])
const decodeCommands = Schema.decodeUnknownOption(
	Schema.Struct({
		commands: Schema.Struct({ _execute_action: Schema.Struct({ suggested_key: Keys }) }),
	}),
)

/**
 * The keys the extension asks for its button (`commands._execute_action`) on `platform`, as Bark writes them
 * (`⇧⌘X`), or `null` when it asks for none. As in Chrome, its `Ctrl` is ⌘ on a Mac, whose Control is `MacCtrl`;
 * elsewhere ⌘ is how Bark writes Ctrl, and there is neither a Command nor a `MacCtrl`.
 */
export const manifestShortcut = (manifest: unknown, platform: "mac" | "windows" | "linux"): string | null => {
	const decoded = decodeCommands(manifest)
	if (Option.isNone(decoded)) return null
	const asked = decoded.value.commands._execute_action.suggested_key
	const keys = typeof asked === "string" ? asked : (asked[platform] ?? asked["default"])
	if (keys === undefined || (platform !== "mac" && /\b(?:MacCtrl|Command)\b/.test(keys))) return null
	return chordOfQuery(keys.replace(/\bCtrl\b/g, "Command").replace(/\bMacCtrl\b/g, "Control"))
}
