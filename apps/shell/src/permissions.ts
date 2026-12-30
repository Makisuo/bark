/**
 * What each site was allowed or refused in the site controls, as it is saved in the profile and asked on
 * every permission request. Pure, so it is tested without Electron; `browser.ts` reads and writes the
 * file, hands Chromium's requests to `verdictFor`, and prompts for those it says to `Ask` about.
 */
import type { NotificationSites } from "@bark/engine"
import {
	type PermissionSetting,
	SITE_PERMISSIONS,
	SitePermission,
	type SitePermissions,
} from "@bark/protocol"
import { Data, Schema } from "effect"
import { listOf } from "./recovery.ts"

/** One decision. A site nobody decided about (`Ask`) has no entry. */
const Decision = Schema.Struct({
	origin: Schema.String,
	permission: SitePermission,
	setting: Schema.Literals(["Allow", "Block"]),
})
export type Decision = typeof Decision.Type

const DecisionsJson = Schema.fromJsonString(Schema.Array(Decision))
export const encodeDecisions = Schema.encodeSync(DecisionsJson)

/**
 * The saved decisions, read one by one: a decision this version cannot read (a permission a newer Bark
 * knows) is left out, not every one. None when the file is missing or is not a list.
 */
const savedDecisions = listOf(Schema.decodeUnknownOption(Decision))
export const decodeDecisions = (text: string | undefined): ReadonlyArray<Decision> =>
	savedDecisions.read(text)
/** How much of `site-permissions.json` reads, for `Storage.load`. */
export const decisionsReadable = savedDecisions.readable

/** The origin a page's permissions are kept under, or `null` for a page without one (`about:blank`). */
export const originOf = (url: string): string | null => {
	if (!URL.canParse(url)) return null
	const { origin, protocol, host } = new URL(url)
	// The URL standard gives an extension's pages no origin, but each extension is one, as in Chrome.
	if (protocol === "chrome-extension:" && host !== "") return `${protocol}//${host}`
	return origin === "null" ? null : origin
}

const settingFor = (
	decisions: ReadonlyArray<Decision>,
	origin: string | null,
	permission: SitePermission,
): PermissionSetting =>
	decisions.find((each) => each.origin === origin && each.permission === permission)?.setting ?? "Ask"

export const permissionsFor = (
	decisions: ReadonlyArray<Decision>,
	origin: string | null,
): SitePermissions => ({
	Camera: settingFor(decisions, origin, "Camera"),
	Microphone: settingFor(decisions, origin, "Microphone"),
	Location: settingFor(decisions, origin, "Location"),
	Notifications: settingFor(decisions, origin, "Notifications"),
	Apps: settingFor(decisions, origin, "Apps"),
	LocalNetwork: settingFor(decisions, origin, "LocalNetwork"),
})

/** The decisions with `permission` set to `setting` for `origin`; `Ask` forgets the decision. */
export const withSetting = (
	decisions: ReadonlyArray<Decision>,
	origin: string,
	permission: SitePermission,
	setting: PermissionSetting,
): ReadonlyArray<Decision> => {
	const rest = decisions.filter((each) => each.origin !== origin || each.permission !== permission)
	return setting === "Ask" ? rest : [...rest, { origin, permission, setting }]
}

export const withoutOrigin = (decisions: ReadonlyArray<Decision>, origin: string): ReadonlyArray<Decision> =>
	decisions.filter((each) => each.origin !== origin)

/** The sites decided about for notifications, as an engine that shows them is told (`NotificationSites`). */
export const notificationSites = (decisions: ReadonlyArray<Decision>): NotificationSites => {
	const origins = (setting: Decision["setting"]) =>
		decisions
			.filter((each) => each.permission === "Notifications" && each.setting === setting)
			.map((each) => each.origin)
	return { allowed: origins("Allow"), blocked: origins("Block") }
}

/**
 * What a Chromium permission comes to before anyone's decision is read. As in Chrome, what nothing asks
 * about is refused, not granted: a permission Bark has no prompt for is one no site gets.
 */
export type Asked = Data.TaggedEnum<{
	/** Harmless, or asked about by a chooser of its own: granted without a word, as Chrome does. */
	Granted: {}
	/** Refused without a word: Bark does not ask about it. */
	Refused: {}
	/** The site controls' permissions it stands for, decided per origin and asked about while at Ask. */
	Site: { readonly permissions: ReadonlyArray<SitePermission> }
}>
export const Asked = Data.taggedEnum<Asked>()

/**
 * Granted to every site without asking, as Chrome grants them:
 *
 * - `fullscreen`, `pointerLock` and `keyboardLock` take over the screen, the mouse or the keys only
 *   while the page is in front, and Escape gives them back.
 * - `clipboard-sanitized-write` writes text or an image the page made to the clipboard; reading it back
 *   (`clipboard-read`) is refused.
 * - `mediaKeySystem` plays protected video (DRM).
 * - `display-capture` and `hid`, `usb`, `serial` and `bluetooth` (a check) open a chooser that asks.
 * - `fileSystem` writes to a file or folder the person chose in a file picker.
 */
const GRANTED: ReadonlySet<string> = new Set([
	"fullscreen",
	"pointerLock",
	"keyboardLock",
	"clipboard-sanitized-write",
	"mediaKeySystem",
	"display-capture",
	"hid",
	"usb",
	"serial",
	"bluetooth",
	"fileSystem",
])

/**
 * Links that are never opened in another app, whoever asks: they run code or open a file (`file:`,
 * `javascript:`, `vbscript:`), are the browser's own, or have been used to attack Windows from a page
 * (`ms-msdt:`, `search-ms:`, `ms-officecmd:`).
 */
const NEVER_OPENED: ReadonlySet<string> = new Set([
	"about",
	"blob",
	"chrome",
	"chrome-extension",
	"data",
	"devtools",
	"file",
	"filesystem",
	"hcp",
	"http",
	"https",
	"javascript",
	"ms-appinstaller",
	"ms-cxh",
	"ms-cxh-full",
	"ms-msdt",
	"ms-officecmd",
	"search",
	"search-ms",
	"shell",
	"vbscript",
	"view-source",
])

/** The scheme of a link to open in another app, without its colon, or `null` for one never opened. */
export const appSchemeOf = (url: string | undefined): string | null => {
	if (url === undefined || !URL.canParse(url)) return null
	const scheme = new URL(url).protocol.slice(0, -1).toLowerCase()
	return NEVER_OPENED.has(scheme) ? null : scheme
}

/**
 * The app the system opens a link in, as the prompt names it: without the `.app`, `.exe` or `.desktop` the
 * system may give, or `null` when it names none.
 */
export const appNameOf = (name: string): string | null => {
	const bare = name.trim().replace(/\.(app|exe|desktop)$/i, "")
	return bare === "" ? null : bare
}

/** What a request or check says beside the permission's name. */
export interface AskedDetails {
	/** The kinds of media `media` asks for: `audio`, `video`. */
	readonly mediaTypes?: ReadonlyArray<string>
	/** The link `openExternal` asks to open in another app. */
	readonly externalUrl?: string | undefined
	/** The manifest permissions of the extension whose page asks, when an extension's page asks. */
	readonly extensionPermissions?: ReadonlyArray<string>
}

/**
 * What Chromium's `permission` comes to (`Asked`). `media` is the camera, the microphone or both, by its
 * media types; `openExternal` is `Apps` unless its link is one never opened. An extension's own page gets
 * reading the clipboard when its manifest asks for it, as in Chrome.
 */
export const askedFor = (permission: string, details: AskedDetails = {}): Asked => {
	const mediaTypes = details.mediaTypes ?? []
	if (permission === "geolocation" || permission === "geolocation-approximate")
		return Asked.Site({ permissions: ["Location"] })
	if (permission === "notifications") return Asked.Site({ permissions: ["Notifications"] })
	if (permission === "media")
		return Asked.Site({
			permissions: SITE_PERMISSIONS.filter(
				(each) =>
					(each === "Camera" && mediaTypes.includes("video")) ||
					(each === "Microphone" && mediaTypes.includes("audio")),
			),
		})
	if (permission === "openExternal")
		return appSchemeOf(details.externalUrl) === null
			? Asked.Refused()
			: Asked.Site({ permissions: ["Apps"] })
	if (permission === "clipboard-read" && (details.extensionPermissions ?? []).includes("clipboardRead"))
		return Asked.Granted()
	return GRANTED.has(permission) ? Asked.Granted() : Asked.Refused()
}

/** What a request gets without asking anyone: refused, granted, or held for the person to answer. */
export type Verdict = "Allow" | "Block" | "Ask"

/** Whether this page was granted `permission` once (Allow Once), which counts as allowed until it goes. */
export type GrantedOnce = (permission: SitePermission) => boolean

const notGranted: GrantedOnce = () => false

/** The permissions `origin` asked for that nobody decided about, and the page was not granted once. */
export const undecided = (
	decisions: ReadonlyArray<Decision>,
	origin: string | null,
	asked: ReadonlyArray<SitePermission>,
	grantedOnce: GrantedOnce = notGranted,
): ReadonlyArray<SitePermission> =>
	asked.filter(
		(permission) => settingFor(decisions, origin, permission) === "Ask" && !grantedOnce(permission),
	)

/**
 * What `origin` gets for the site controls' permissions it asked for (`Asked.Site`): refused if one of
 * them is blocked, granted once every one is allowed, and otherwise asked.
 */
export const verdictFor = (
	decisions: ReadonlyArray<Decision>,
	origin: string | null,
	asked: ReadonlyArray<SitePermission>,
	grantedOnce: GrantedOnce = notGranted,
): Verdict => {
	if (asked.some((permission) => settingFor(decisions, origin, permission) === "Block")) return "Block"
	return undecided(decisions, origin, asked, grantedOnce).length === 0 ? "Allow" : "Ask"
}

/** The decisions with every one of `permissions` set to `setting` for `origin`: a prompt's answer. */
export const withAnswer = (
	decisions: ReadonlyArray<Decision>,
	origin: string,
	permissions: ReadonlyArray<SitePermission>,
	setting: "Allow" | "Block",
): ReadonlyArray<Decision> =>
	permissions.reduce((next, permission) => withSetting(next, origin, permission, setting), decisions)
