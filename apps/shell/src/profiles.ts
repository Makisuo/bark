/**
 * Where each profile keeps its things, and the list of profiles saved in `profiles.json`. The default
 * profile keeps the files and the session a browser had before profiles, so nothing moves on upgrade;
 * every other one lives in `profiles/<id>/` with a session of its own. Pure, so it is tested without
 * Electron.
 */
import { DEFAULT_PROFILE_ID, ProfileIcon, ProfileId, ThemeId } from "@bark/protocol"
import { Schema } from "effect"
import { join } from "node:path"

export const ProfileMeta = Schema.Struct({
	id: ProfileId,
	name: Schema.String,
	themeId: ThemeId,
	icon: ProfileIcon,
})
export type ProfileMeta = typeof ProfileMeta.Type

const SavedProfilesJson = Schema.fromJsonString(
	Schema.Struct({ profiles: Schema.Array(ProfileMeta), active: ProfileId }),
)
const decodeSavedProfiles = Schema.decodeUnknownOption(SavedProfilesJson)
export const encodeSavedProfiles = Schema.encodeSync(SavedProfilesJson)

/**
 * The saved profiles and the one that was active. With none saved there is the default profile alone,
 * in `themeId`: the theme the window had before profiles.
 */
export const readProfiles = (
	text: string | undefined,
	themeId: ThemeId,
): { readonly profiles: ReadonlyArray<ProfileMeta>; readonly active: ProfileId } => {
	const decoded = decodeSavedProfiles(text)
	const first = decoded._tag === "Some" ? decoded.value.profiles[0] : undefined
	if (decoded._tag === "None" || first === undefined) {
		const icon = ProfileIcon.cases.Glyph.make({ name: "home" })
		return {
			profiles: [{ id: DEFAULT_PROFILE_ID, name: "Personal", themeId, icon }],
			active: DEFAULT_PROFILE_ID,
		}
	}
	const { profiles, active } = decoded.value
	return { profiles, active: profiles.some((each) => each.id === active) ? active : first.id }
}

/** The directory the profile's files (`sidebar.json`, `extensions.json`, …) are in. */
export const profileDir = (userData: string, id: ProfileId) =>
	id === DEFAULT_PROFILE_ID ? userData : join(userData, "profiles", id)

/** The persistent session partition the profile's tabs and extensions live in. */
export const profilePartition = (id: ProfileId) =>
	id === DEFAULT_PROFILE_ID ? "persist:bark" : `persist:bark-${id}`
