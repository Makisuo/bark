/**
 * Where each profile keeps its things, and the list of profiles saved in `profiles.json`. The default
 * profile keeps the files and the session a browser had before profiles, so nothing moves on upgrade;
 * every other one lives in `profiles/<id>/` with a session of its own. Pure, so it is tested without
 * Electron.
 */
import { DEFAULT_PROFILE_ID, ProfileIcon, ProfileId, ThemeId } from "@bark/protocol"
import { Option, Schema } from "effect"
import { join } from "node:path"
import { type Readable } from "./recovery.ts"

export const ProfileMeta = Schema.Struct({
	id: ProfileId,
	name: Schema.String,
	themeId: ThemeId,
	icon: ProfileIcon,
})
export type ProfileMeta = typeof ProfileMeta.Type

export const encodeSavedProfiles = Schema.encodeSync(
	Schema.fromJsonString(Schema.Struct({ profiles: Schema.Array(ProfileMeta), active: ProfileId })),
)
/**
 * BOUNDARY: the file read entry by entry, so a profile this build cannot read (one a later Bark saved,
 * say) is left out rather than every profile with it. Its directory stays where it is.
 */
const decodeLooseProfiles = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.Struct({ profiles: Schema.Array(Schema.Unknown), active: Schema.Unknown })),
)
const decodeProfile = Schema.decodeUnknownOption(ProfileMeta)
const decodeProfileId = Schema.decodeUnknownOption(ProfileId)

/** How much of `profiles.json` can be read (`recovery.ts`). */
export const readableProfiles = (text: string): Readable =>
	Option.match(decodeLooseProfiles(text), {
		onNone: (): Readable => "Unreadable",
		onSome: ({ profiles, active }) =>
			Option.isSome(decodeProfileId(active)) &&
			profiles.every((each) => Option.isSome(decodeProfile(each)))
				? "Whole"
				: "Partial",
	})

/**
 * The saved profiles and the one that was active. With none saved there is the default profile alone,
 * in `themeId`: the theme the window had before profiles.
 */
export const readProfiles = (
	text: string | undefined,
	themeId: ThemeId,
): { readonly profiles: ReadonlyArray<ProfileMeta>; readonly active: ProfileId } => {
	const loose = Option.getOrUndefined(decodeLooseProfiles(text))
	const profiles = (loose?.profiles ?? []).flatMap((each) => Option.toArray(decodeProfile(each)))
	const first = profiles[0]
	if (first === undefined) {
		const icon = ProfileIcon.cases.Glyph.make({ name: "home" })
		return {
			profiles: [{ id: DEFAULT_PROFILE_ID, name: "Personal", themeId, icon }],
			active: DEFAULT_PROFILE_ID,
		}
	}
	const active = Option.getOrUndefined(decodeProfileId(loose?.active))
	return { profiles, active: profiles.find((each) => each.id === active)?.id ?? first.id }
}

/** The directory the profile's files (`sidebar.json`, `extensions.json`, …) are in. */
export const profileDir = (userData: string, id: ProfileId) =>
	id === DEFAULT_PROFILE_ID ? userData : join(userData, "profiles", id)

/** The persistent session partition the profile's tabs and extensions live in. */
export const profilePartition = (id: ProfileId) =>
	id === DEFAULT_PROFILE_ID ? "persist:bark" : `persist:bark-${id}`
