/**
 * What each site was allowed or refused in the site controls, as it is saved in the profile and asked on
 * every permission request. Pure, so it is tested without Electron; `browser.ts` reads and writes the
 * file, hands Chromium's requests to `verdictFor`, and prompts for those it says to `Ask` about.
 */
import {
	type PermissionSetting,
	SITE_PERMISSIONS,
	SitePermission,
	type SitePermissions,
} from "@bark/protocol"
import { Schema } from "effect"

/** One decision. A site nobody decided about (`Ask`) has no entry. */
const Decision = Schema.Struct({
	origin: Schema.String,
	permission: SitePermission,
	setting: Schema.Literals(["Allow", "Block"]),
})
export type Decision = typeof Decision.Type

const DecisionsJson = Schema.fromJsonString(Schema.Array(Decision))
const decodeDecisionsJson = Schema.decodeUnknownOption(DecisionsJson)
export const encodeDecisions = Schema.encodeSync(DecisionsJson)

/** The saved decisions, or none when the file is missing or is not what this writes. */
export const decodeDecisions = (text: string | undefined): ReadonlyArray<Decision> => {
	const decoded = decodeDecisionsJson(text)
	return decoded._tag === "Some" ? decoded.value : []
}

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

/**
 * Which of the site controls' permissions a Chromium permission stands for. `media` is the camera, the
 * microphone or both, by its media types; a permission the site controls do not cover is none of them.
 */
export const permissionsAsked = (
	permission: string,
	mediaTypes: ReadonlyArray<string>,
): ReadonlyArray<SitePermission> => {
	if (permission === "geolocation" || permission === "geolocation-approximate") return ["Location"]
	if (permission === "notifications") return ["Notifications"]
	if (permission !== "media") return []
	return SITE_PERMISSIONS.filter(
		(each) =>
			(each === "Camera" && mediaTypes.includes("video")) ||
			(each === "Microphone" && mediaTypes.includes("audio")),
	)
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
 * What `origin` gets for what it asked: refused if one of the permissions is blocked, granted once every
 * one is allowed (a permission the site controls do not cover asks for nothing), and otherwise asked.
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
